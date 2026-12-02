-- Tests config lookups: team sides, unit matching, roster ids, and per-team settings.

local T = require("testing")
local MatchConfig = require("gc/match_config")

-- Config used by most cases.
local function sample()
    return MatchConfig.new({
        teams = { ["1"] = "b", ["2"] = "a" },
        units = {
            { itemId = "death", assetNames = { "Kits/Death", "", "Bad|Kit", 5 }, verified = true, side = "a" },
            { itemId = "shared", assetNames = { "Kits/Shared" }, verified = true },
            { itemId = "ghost", assetNames = { "Kits/Ghost" }, verified = false, side = "a" },
            "not a table",
        },
        players = {
            { playerID = "0", name = "Ada", side = "a", kyberUserId = 42 },
            { playerID = "1", name = "Bob", side = "b" },
        },
        starLevels = { a = 3, b = 1.7 },
        progressionTiers = { a = { gunTier = 2, attachmentTier = 1.5 } },
        fallbackKit = { a = "Kits/Fallback", b = "" },
        revokedUnlocks = { a = { 1, 2 }, any = { 9 } },
    })
end

T.test("config: sanitizing drops blank, non-string, and pipe kit names and counts the pipes", function()
    local config = sample()
    T.eq(config:units()[1].assetNames, { "Kits/Death" })
    T.eq(config.skippedPipeKits, 1)
    T.eq(#config:units(), 3)
end)

T.test("config: teams map through config.teams by floored id", function()
    local config = sample()
    T.eq(config:sideForTeam(1), "b")
    T.eq(config:sideForTeam(2.9), "a")
    T.eq(config:sideForTeam(3), nil)
    T.eq(config:sideForTeam(nil), nil)
    T.eq(MatchConfig.empty():sideForTeam(1), nil)
end)

T.test("config: kits match verified units case-insensitively; side-less units match both sides", function()
    local config = sample()
    T.eq(config:matchUnit("kits/DEATH", "a"), "death")
    T.eq(config:matchUnit("Kits/Death", "b"), nil)
    T.eq(config:matchUnit("Kits/Shared", "b"), "shared")
    T.eq(config:matchUnit("Kits/Ghost", "a"), nil)
    T.eq(config:matchUnit("", "a"), nil)
    T.eq(config:assetNamesForItem("death", "a"), { "Kits/Death" })
    T.ok(config:hasVerifiedAssets())
end)

T.test("config: roster lookups by Kyber id, exact name, then case-insensitive name", function()
    local config = sample()
    T.eq(config:gcPlayerId("Someone", "42"), "0")
    T.eq(config:gcPlayerId("Bob", nil), "1")
    T.eq(config:gcPlayerId("bob", ""), "1")
    T.eq(config:gcPlayerId("Nobody", nil), nil)
    T.ok(config:hasRosterOnSide("a"))
    T.ok(not config:hasRosterOnSide(nil))
    T.eq(config:rosterSideForName("Ada"), "a")
    T.eq(config:rosterSide("Someone", "42"), "a")
    T.eq(config:rosterSide("bob", nil), "b")
    T.eq(config:rosterSide("Nobody", nil), nil)
end)

T.test("config: a seat named with a dev-instance tag matches the bare in-game persona", function()
    local config = sample()
    T.ok(config:setPlayers({
        { playerID = "0", name = "mellorbunch [g]", side = "b" },
        { playerID = "1", name = "LightEscape", side = "a" },
        { playerID = "2", name = "Odd [x y]", side = "a" },
    }))
    T.eq(config:rosterSide("mellorbunch", nil), "b")
    T.eq(config:rosterSide("MellorBunch", nil), "b")
    T.eq(config:rosterSideForName("mellorbunch"), "b")
    T.eq(config:gcPlayerId("mellorbunch", nil), "0")
    T.eq(config:rosterSide("mellor", nil), nil)
    T.eq(config:rosterSide("Odd", nil), nil, "a bracket with a space is part of the name, not a tag")
end)

T.test("config: the master's roster update replaces the players and drops rows that are not seats", function()
    local config = sample()
    T.ok(config:setPlayers({ { playerID = "7", name = "Dan", side = "b", kyberUserId = "9" }, { name = "NoId" }, "junk", { playerID = "8", name = "Eve", side = "x" } }))
    T.eq(config:get("players"), { { playerID = "7", name = "Dan", side = "b", kyberUserId = "9" }, { playerID = "8", name = "Eve" } })
    T.eq(config:rosterSide("Dan", nil), "b")
    T.eq(config:rosterSide("Ada", nil), nil, "a seat missing from the update is gone")
    T.ok(not config:setPlayers(nil))
    T.eq(#config:get("players"), 2, "a bad update keeps the last roster")
end)

T.test("config: a side's Kyber team is the inverse of config.teams", function()
    local config = sample()
    T.eq(config:teamForSide("a"), 2)
    T.eq(config:teamForSide("b"), 1)
    T.eq(config:teamForSide(nil), nil)
    T.eq(MatchConfig.empty():teamForSide("a"), nil)
end)

T.test("config: per-team star levels, tiers, and fallback kits", function()
    local config = sample()
    T.eq({ config:starLevelsByTeam() }, { 1, 3 })
    T.eq({ config:progressionTiersForTeam(2) }, { 2, 1, -1 })
    T.eq({ config:progressionTiersForTeam(1) }, { -1, -1, -1 })
    T.eq(config:fallbackKit("a"), "Kits/Fallback")
    T.eq(config:fallbackKit("b"), nil)
    T.eq({ config:fallbackKitsByTeam() }, { "", "Kits/Fallback" })
    T.eq(MatchConfig.empty():starLevelsByTeam(), nil)
end)

T.test("config: revoked unlocks fall back to the any list", function()
    local config = sample()
    T.eq(config:revokedUnlocksFor("a"), { 1, 2 })
    T.eq(config:revokedUnlocksFor("b"), { 9 })
    T.eq(config:revokedUnlocksFor(nil), { 9 })
    T.ok(not MatchConfig.empty():hasRevokedUnlocks())
end)

T.test("config: unexpected stages become unknown; locked ids are recognized", function()
    T.eq(MatchConfig.new({ stage = "orbit" }):stage(), "orbit")
    T.eq(MatchConfig.new({ stage = "space" }):stage(), "unknown")
    T.ok(MatchConfig.isLockedUnitId("__locked:clones:arc"))
    T.ok(not MatchConfig.isLockedUnitId("death"))
end)

T.test("config: unlock mode follows the unit's shop category", function()
    local config = MatchConfig.new({ spawnModes = { vehicle = "unlock", hero = "count" } })
    T.ok(config:isUnlockModeUnit({ category = "vehicles" }))
    T.ok(not config:isUnlockModeUnit({ category = "heroes" }))
    T.ok(not config:isUnlockModeUnit({ category = "other" }))
end)
