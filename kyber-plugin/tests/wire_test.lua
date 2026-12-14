-- Tests the GCR1, GCS1, and GCU1 line encoders.

local T = require("testing")
local Ledger = require("gc/ledger")
local MatchConfig = require("gc/match_config")
local Wire = require("gc/wire")

-- Counts onTooLong calls.
local function counter()
    local state = { calls = 0 }
    state.hit = function()
        state.calls = state.calls + 1
    end
    return state
end

T.test("wire: count entry is kit:cur:start with floored numbers", function()
    local tooLong = counter()
    T.eq(Wire.countEntry("Kits/A", 2.7, 5, tooLong.hit), "Kits/A:2:5")
    T.eq(tooLong.calls, 0)
end)

T.test("wire: an entry longer than 175 characters is dropped", function()
    local tooLong = counter()
    T.eq(Wire.countEntry(string.rep("k", 171), 1, 1, tooLong.hit), string.rep("k", 171) .. ":1:1")
    T.eq(Wire.countEntry(string.rep("k", 172), 1, 1, tooLong.hit), nil)
    T.eq(tooLong.calls, 1)
    T.eq(Wire.modeEntry(string.rep("k", 173), "L"), string.rep("k", 173) .. ":L")
    T.eq(Wire.modeEntry(string.rep("k", 174), "L"), nil)
end)

T.test("wire: lines pack entries up to 180 characters and start with GCR1|", function()
    local tooLong = counter()
    local entries = {}
    for index = 1, 20 do
        entries[index] = string.format("Gameplay/Kits/K%02d:%d:%d", index, index, 9)
    end
    local lines = Wire.gcrLines(entries, tooLong.hit)
    T.ok(#lines > 1, "split across lines")
    local rebuilt = {}
    for _, line in ipairs(lines) do
        T.ok(#line <= 180, "line within cap")
        T.eq(string.sub(line, 1, 5), "GCR1|")
        for entry in string.gmatch(string.sub(line, 6), "[^|]+") do
            rebuilt[#rebuilt + 1] = entry
        end
    end
    T.eq(rebuilt, entries)
    T.eq(tooLong.calls, 0)
end)

T.test("wire: empty entries give no lines", function()
    T.eq(Wire.gcrLines({}, function() end), {})
end)

T.test("wire: side entries follow config order, mark unlock-mode zero kits L, and read locked items as 0:0", function()
    local config = MatchConfig.new({
        spawnModes = { vehicle = "unlock" },
        units = {
            { itemId = "death", assetNames = { "Kits/Death", "Kits/Death-AP" }, verified = true, side = "a", category = "reinforcements" },
            { itemId = "atst", assetNames = { "Kits/ATST" }, verified = true, side = "a", category = "vehicles" },
            { itemId = "luke", assetNames = { "Kits/Luke" }, verified = true, side = "b", category = "heroes" },
            { itemId = "ghost", assetNames = { "Kits/Ghost" }, verified = false, side = "a" },
            { itemId = "unbudgeted", assetNames = { "Kits/None" }, verified = true, side = "a" },
            { itemId = "__locked:x:arc", assetNames = { "Kits/Arc" }, verified = true, category = "vehicles" },
        },
    })
    local ledger = Ledger.new({ a = { death = 3, atst = 0, ghost = 1 }, b = { luke = 1 } })
    ledger:consume("a", "death")
    local entries = Wire.sideEntries(config, ledger, "a", nil, function() end)
    T.eq(entries, { "Kits/Death:2:3", "Kits/Death-AP:2:3", "Kits/ATST:0:0", "Kits/ATST:L", "Kits/Arc:0:0", "Kits/Arc:L" })
    T.eq(Wire.sideEntries(config, ledger, "a", { death = true }, function() end), { "Kits/Death:2:3", "Kits/Death-AP:2:3" })
    T.eq(Wire.sideEntries(config, ledger, "c", nil, function() end), {})
end)

T.test("wire: a bot pool the side's players see adds kit:B<n> after each reinforcement and vehicle kit, never heroes", function()
    local raw = {
        allowAiReinforcements = true,
        players = { { playerID = "0", name = "Ada", side = "a" } },
        units = {
            { itemId = "death", assetNames = { "Kits/Death", "Kits/Death-AP" }, verified = true, side = "a", category = "reinforcements" },
            { itemId = "atst", assetNames = { "Kits/ATST" }, verified = true, side = "a", category = "vehicles" },
            { itemId = "vader", assetNames = { "Kits/Vader" }, verified = true, side = "a", category = "heroes" },
            { itemId = "luke", assetNames = { "Kits/Luke" }, verified = true, side = "b", category = "heroes" },
        },
    }
    local ledger = Ledger.new({ a = { death = 3, atst = 1, vader = 1 }, b = { luke = 1 } })
    local bots = Ledger.new({ a = { death = 2, atst = 0, vader = 0 }, b = {} })
    bots:consume("a", "death")
    local entries = Wire.sideEntries(MatchConfig.new(raw), ledger, "a", nil, function() end, bots)
    T.eq(entries, { "Kits/Death:3:3", "Kits/Death:B1", "Kits/Death-AP:3:3", "Kits/Death-AP:B1", "Kits/ATST:1:1", "Kits/ATST:B0", "Kits/Vader:1:1" })
    T.eq(Wire.sideEntries(MatchConfig.new(raw), ledger, "b", nil, function() end, bots), { "Kits/Luke:1:1" }, "no players on b, no pool")
    raw.allowAiReinforcements = false
    T.eq(Wire.sideEntries(MatchConfig.new(raw), ledger, "a", { death = true }, function() end, bots), { "Kits/Death:3:3", "Kits/Death-AP:3:3" },
        "bots there take no reinforcements")
    T.eq(Wire.botEntry(string.rep("k", 172), 3), string.rep("k", 172) .. ":B3")
    T.eq(Wire.botEntry(string.rep("k", 173), 3), nil)
end)

T.test("wire: star line and unlock lines", function()
    T.eq(Wire.starLine(2, -1), "GCS1|2:-1")
    T.eq(Wire.unlockLines({}, 3), { "GCU1|S|3|" })
    local bits = {}
    for index = 1, 25 do
        bits[index] = index * 10
    end
    T.eq(Wire.unlockLines(bits, 7), {
        "GCU1|S|7|10,20,30,40,50,60,70,80,90,100,110,120",
        "GCU1|A|7|130,140,150,160,170,180,190,200,210,220,230,240",
        "GCU1|A|7|250",
    })
    T.eq(Wire.unlockLines({}, 4, 2), { "GCU1|S2|4|" })
    T.eq(Wire.unlockLines(bits, 8, 1)[1], "GCU1|S1|8|10,20,30,40,50,60,70,80,90,100,110,120")
    T.eq(Wire.unlockLines(bits, 8, 1)[3], "GCU1|A1|8|250")
end)
