-- Encodes the admin-chat lines Kyber.dll reads: GCR1 reinforcement counts, GCS1 star levels, GCU1 revoked unlocks.

local BotPool = require("gc/bot_pool")
local MatchConfig = require("gc/match_config")

local Wire = {}

Wire.GCR_PREFIX = "GCR1|"
Wire.GCR_MAX_LINE = 180
Wire.STAR_PREFIX = "GCS1|"
Wire.UNLOCK_PREFIX = "GCU1|"
Wire.UNLOCK_CHUNK = 12

-- True when one entry fits on a GCR1 line by itself.
local function fitsLine(entry)
    return #Wire.GCR_PREFIX + #entry <= Wire.GCR_MAX_LINE
end

-- "kit:cur:start" count entry, or nil (reported through onTooLong) when it cannot fit on one line.
function Wire.countEntry(kit, cur, start, onTooLong)
    local row = kit .. ":" .. tostring(math.floor(cur)) .. ":" .. tostring(math.floor(start))
    if not fitsLine(row) then
        onTooLong()
        return nil
    end
    return row
end

-- "kit:B<n>" entry: what the side's bots may still spawn of the kit, or nil when it cannot fit on one line. Older
-- Kyber.dll builds skip it (it is neither a count nor a mark).
function Wire.botEntry(kit, bots)
    local row = kit .. ":B" .. tostring(math.max(0, math.floor(bots)))
    if not fitsLine(row) then
        return nil
    end
    return row
end

-- True when the side's bots spawn from their own pool that the side's players should see: the side has campaign
-- players and bots there may take reinforcements and vehicles.
function Wire.showsBotPool(config, side)
    return config:get("allowAiReinforcements") == true and BotPool.covers(config, side)
end

-- "kit:<mode>" mark entry (mode "L" = unlock-mode kit not bought), or nil when it cannot fit on one line.
function Wire.modeEntry(kit, mode)
    local row = kit .. ":" .. mode
    if not fitsLine(row) then
        return nil
    end
    return row
end

-- Count entry for one kit of a budgeted item; locked items read 0:0. Nil when the start count is invalid.
local function itemEntry(kit, side, itemId, ledger, onTooLong)
    local start = 0
    local cur = 0
    if not MatchConfig.isLockedUnitId(itemId) then
        start = ledger:start(side, itemId)
        if type(start) ~= "number" or start < 0 then
            return nil
        end
        cur = ledger:left(side, itemId) or 0
        if cur < 0 then
            cur = 0
        end
    end
    return Wire.countEntry(kit, cur, start, onTooLong)
end

-- GCR1 entries for one side in config order, optionally limited to the item ids in itemIdFilter. With botLedger,
-- each kit of a unit the side's bot pool holds also gets a "kit:B<n>" entry after its count.
function Wire.sideEntries(config, ledger, side, itemIdFilter, onTooLong, botLedger)
    local entries = {}
    if side ~= "a" and side ~= "b" or config:units() == nil then
        return entries
    end
    local showBots = botLedger ~= nil and Wire.showsBotPool(config, side)
    for _, unit in ipairs(config:sideUnits(side)) do
        local itemId = unit.itemId
        if itemIdFilter == nil or itemIdFilter[itemId] then
            local start = ledger:start(side, itemId)
            local locked = MatchConfig.isLockedUnitId(itemId)
            if locked or (type(start) == "number" and start >= 0) then
                local markLocked = config:isUnlockModeUnit(unit) and (locked or start == 0)
                local bots = showBots and not locked and BotPool.COPIED_CATEGORIES[unit.category] and botLedger:left(side, itemId) or nil
                for _, asset in ipairs(unit.assetNames) do
                    if type(asset) == "string" and asset ~= "" then
                        entries[#entries + 1] = itemEntry(asset, side, itemId, ledger, onTooLong)
                        if markLocked then
                            entries[#entries + 1] = Wire.modeEntry(asset, "L")
                        end
                        if type(bots) == "number" then
                            entries[#entries + 1] = Wire.botEntry(asset, bots)
                        end
                    end
                end
            end
        end
    end
    return entries
end

-- Packs GCR1 entries into as few lines as fit the length cap; an entry too long alone is dropped via onTooLong.
function Wire.gcrLines(entries, onTooLong)
    local lines = {}
    if type(entries) ~= "table" or entries[1] == nil then
        return lines
    end
    local current = Wire.GCR_PREFIX
    for _, entry in ipairs(entries) do
        local add = entry
        if current ~= Wire.GCR_PREFIX then
            add = "|" .. entry
        end
        if #current + #add > Wire.GCR_MAX_LINE then
            if current ~= Wire.GCR_PREFIX then
                lines[#lines + 1] = current
            end
            if fitsLine(entry) then
                current = Wire.GCR_PREFIX .. entry
            else
                onTooLong()
            end
        else
            current = current .. add
        end
    end
    if current ~= Wire.GCR_PREFIX then
        lines[#lines + 1] = current
    end
    return lines
end

-- "GCS1|<team1>:<team2>" star card level line.
function Wire.starLine(team1, team2)
    return Wire.STAR_PREFIX .. tostring(team1) .. ":" .. tostring(team2)
end

-- "GCU1|S|<gen>|<bits>" then "GCU1|A|<gen>|<bits>" lines, 12 bits per line; an empty list sends one empty S line.
-- A team (1 or 2) tags the ops ("S1", "A1") so a client keeps that team's set apart from its own side's.
function Wire.unlockLines(revoked, generation, team)
    local gen = tostring(generation)
    local tag = team and tostring(team) or ""
    if #revoked == 0 then
        return { Wire.UNLOCK_PREFIX .. "S" .. tag .. "|" .. gen .. "|" }
    end
    local lines = {}
    for startIdx = 1, #revoked, Wire.UNLOCK_CHUNK do
        local parts = {}
        local endIdx = math.min(startIdx + Wire.UNLOCK_CHUNK - 1, #revoked)
        for i = startIdx, endIdx do
            parts[#parts + 1] = tostring(revoked[i])
        end
        local op = (startIdx == 1 and "S" or "A") .. tag
        lines[#lines + 1] = Wire.UNLOCK_PREFIX .. op .. "|" .. gen .. "|" .. table.concat(parts, ",")
    end
    return lines
end

return Wire
