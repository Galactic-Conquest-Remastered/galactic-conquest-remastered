-- Read-only view of one gc-config.lua table: team sides, unit catalog, roster, and per-team settings.

local MatchConfig = {}
MatchConfig.__index = MatchConfig

local SIDES = { "a", "b" }
MatchConfig.SIDES = SIDES

-- Shop category to the config.spawnModes key.
local SPAWN_MODE_KEY = { reinforcements = "reinforcement", vehicles = "vehicle", heroes = "hero" }

-- True when an item id marks a permanently locked, non-purchasable unit.
function MatchConfig.isLockedUnitId(itemId)
    return type(itemId) == "string" and string.sub(itemId, 1, 9) == "__locked:"
end

-- True when a unit row applies to the given side (a unit without a side matches both).
local function unitMatchesSide(unit, side)
    if type(unit) ~= "table" then
        return false
    end
    if unit.side == nil then
        return true
    end
    return unit.side == side
end

-- True when a unit is verified, names an item id, lists kits, and applies to side.
local function isSideUnit(unit, side)
    return type(unit) == "table"
        and unit.verified == true
        and type(unit.itemId) == "string"
        and type(unit.assetNames) == "table"
        and unitMatchesSide(unit, side)
end

-- Copies unit rows, dropping empty kit names and kit names containing the GCR1 separator; also returns how many had one.
local function sanitizeUnits(units)
    if type(units) ~= "table" then
        return {}, 0
    end
    local out = {}
    local pipeKits = 0
    for _, unit in ipairs(units) do
        if type(unit) == "table" then
            local copy = {}
            for key, value in pairs(unit) do
                copy[key] = value
            end
            if type(copy.assetNames) == "table" then
                local names = {}
                for _, asset in ipairs(copy.assetNames) do
                    if type(asset) == "string" and asset ~= "" then
                        if string.find(asset, "|", 1, true) then
                            pipeKits = pipeKits + 1
                        else
                            names[#names + 1] = asset
                        end
                    end
                end
                copy.assetNames = names
            end
            out[#out + 1] = copy
        end
    end
    return out, pipeKits
end

-- Wraps a raw config table; its units are replaced by a sanitized copy and skippedPipeKits counts dropped names.
function MatchConfig.new(raw)
    local units, pipeKits = sanitizeUnits(raw.units)
    raw.units = units
    return setmetatable({ raw = raw, skippedPipeKits = pipeKits }, MatchConfig)
end

-- Config with no fields, used before any gc-config.lua has loaded.
function MatchConfig.empty()
    return setmetatable({ raw = {}, skippedPipeKits = 0 }, MatchConfig)
end

-- The raw config value for one top-level key.
function MatchConfig:get(key)
    return self.raw[key]
end

-- Conquest side ("a"/"b") for a Kyber team id through config.teams, or nil.
function MatchConfig:sideForTeam(team)
    local teams = self.raw.teams
    if type(teams) ~= "table" or team == nil then
        return nil
    end
    local side = teams[tostring(math.floor(team))]
    if side == "a" or side == "b" then
        return side
    end
    return nil
end

-- Units in config order, or nil when the config has no unit list.
function MatchConfig:units()
    local units = self.raw.units
    if type(units) ~= "table" then
        return nil
    end
    return units
end

-- True when the unit's shop category is in unlock mode (bought once, then unlimited).
function MatchConfig:isUnlockModeUnit(unit)
    local key = type(unit) == "table" and SPAWN_MODE_KEY[unit.category] or nil
    local modes = self.raw.spawnModes
    return key ~= nil and type(modes) == "table" and modes[key] == "unlock"
end

-- Verified units that apply to one side, in config order.
function MatchConfig:sideUnits(side)
    local list = {}
    local units = self:units()
    if units == nil then
        return list
    end
    for _, unit in ipairs(units) do
        if isSideUnit(unit, side) then
            list[#list + 1] = unit
        end
    end
    return list
end

-- True when any verified unit lists at least one kit id.
function MatchConfig:hasVerifiedAssets()
    for _, unit in ipairs(self:units() or {}) do
        if type(unit) == "table" and unit.verified == true and type(unit.assetNames) == "table" then
            if unit.assetNames[1] ~= nil then
                return true
            end
        end
    end
    return false
end

-- Item id of the first verified side unit whose kit list contains kit (case-insensitive), or nil.
function MatchConfig:matchUnit(kit, side)
    if type(kit) ~= "string" or kit == "" or self:units() == nil or side == nil then
        return nil
    end
    local wanted = string.lower(kit)
    for _, unit in ipairs(self:sideUnits(side)) do
        for _, asset in ipairs(unit.assetNames) do
            if type(asset) == "string" and string.lower(asset) == wanted then
                return unit.itemId
            end
        end
    end
    return nil
end

-- Shop category of the first verified side unit with this item id, or nil.
function MatchConfig:unitCategory(itemId, side)
    if type(itemId) ~= "string" or side == nil then
        return nil
    end
    for _, unit in ipairs(self:sideUnits(side)) do
        if unit.itemId == itemId then
            return unit.category
        end
    end
    return nil
end

-- Kit names of the first verified side unit with this item id.
function MatchConfig:assetNamesForItem(itemId, side)
    local names = {}
    if type(itemId) ~= "string" or self:units() == nil or side == nil then
        return names
    end
    for _, unit in ipairs(self:sideUnits(side)) do
        if unit.itemId == itemId then
            for _, asset in ipairs(unit.assetNames) do
                if type(asset) == "string" and asset ~= "" then
                    names[#names + 1] = asset
                end
            end
            return names
        end
    end
    return names
end

-- True when config.players seats at least one roster entry on side.
function MatchConfig:hasRosterOnSide(side)
    local players = self.raw.players
    if side == nil or type(players) ~= "table" then
        return false
    end
    for _, row in ipairs(players) do
        if type(row) == "table" and row.side == side then
            return true
        end
    end
    return false
end

-- Roster side for a persona name, matched like rosterRow without a Kyber id, or nil.
function MatchConfig:rosterSideForName(name)
    return self:rosterSide(name, nil)
end

-- First roster row (with a string playerID) that matches, or nil.
local function findRow(players, matches)
    for _, row in ipairs(players) do
        if type(row) == "table" and type(row.playerID) == "string" and matches(row) then
            return row
        end
    end
    return nil
end

-- A seat name without a trailing dev-instance tag such as " [g]", lowercased; the game shows the bare persona.
local function bareName(name)
    local base = string.match(name, "^(.-)%s+%[[%w_%-]+%]%s*$") or name
    return string.lower((string.gsub(base, "^%s+", "")))
end

-- Roster row by Kyber user id, then exact persona, then case-insensitive persona, then persona without the seat's
-- dev-instance tag; nil when none matches.
function MatchConfig:rosterRow(persona, kyberUserId)
    local players = self.raw.players
    if type(players) ~= "table" then
        return nil
    end
    local byId = kyberUserId ~= nil and kyberUserId ~= "" and findRow(players, function(row)
        return row.kyberUserId ~= nil and tostring(row.kyberUserId) == kyberUserId
    end)
    if byId then
        return byId
    end
    if persona == nil then
        return nil
    end
    local lower = string.lower(persona)
    return findRow(players, function(row)
        return row.name == persona
    end) or findRow(players, function(row)
        return type(row.name) == "string" and string.lower(row.name) == lower
    end) or findRow(players, function(row)
        return type(row.name) == "string" and bareName(row.name) == lower
    end)
end

-- One roster row from the master as config.players holds it, or nil when it is not a seat row.
local function rosterEntry(row)
    if type(row) ~= "table" or type(row.playerID) ~= "string" or type(row.name) ~= "string" then
        return nil
    end
    local side = (row.side == "a" or row.side == "b") and row.side or nil
    local id = type(row.kyberUserId) == "string" and row.kyberUserId or nil
    return { playerID = row.playerID, name = row.name, side = side, kyberUserId = id }
end

-- Replaces config.players with the master's current seats; a list that is not a table is ignored.
function MatchConfig:setPlayers(rows)
    if type(rows) ~= "table" then
        return false
    end
    local players = {}
    for _, row in ipairs(rows) do
        players[#players + 1] = rosterEntry(row)
    end
    self.raw.players = players
    return true
end

-- Galactic Conquest player id for a Kyber player, or nil.
function MatchConfig:gcPlayerId(persona, kyberUserId)
    local row = self:rosterRow(persona, kyberUserId)
    return row and row.playerID or nil
end

-- Campaign side ("a"/"b") the roster seats a Kyber player on, or nil.
function MatchConfig:rosterSide(persona, kyberUserId)
    local row = self:rosterRow(persona, kyberUserId)
    if row ~= nil and (row.side == "a" or row.side == "b") then
        return row.side
    end
    return nil
end

-- Kyber team id (1 or 2) that config.teams gives a side, or nil.
function MatchConfig:teamForSide(side)
    for team = 1, 2 do
        if side ~= nil and self:sideForTeam(team) == side then
            return team
        end
    end
    return nil
end

-- Star card levels (0-based) for Kyber teams 1 and 2, -1 for an unmapped team; nil when the config has none.
function MatchConfig:starLevelsByTeam()
    local levels = self.raw.starLevels
    if type(levels) ~= "table" then
        return nil
    end
    -- Level for one team, -1 when unmapped.
    local function levelFor(team)
        local value = levels[self:sideForTeam(team) or ""]
        return type(value) == "number" and math.floor(value) or -1
    end
    return levelFor(1), levelFor(2)
end

-- Gun tier, attachment tier, and card rank for one Kyber team (-1 for each missing value).
function MatchConfig:progressionTiersForTeam(team)
    local tiers = self.raw.progressionTiers
    local row = type(tiers) == "table" and tiers[self:sideForTeam(team) or ""] or nil
    if type(row) ~= "table" then
        return -1, -1, -1
    end
    local gun = type(row.gunTier) == "number" and math.floor(row.gunTier) or -1
    local att = type(row.attachmentTier) == "number" and math.floor(row.attachmentTier) or -1
    local rank = type(row.cardRank) == "number" and math.floor(row.cardRank) or -1
    return gun, att, rank
end

-- Fallback kit for a side, or nil when it is missing or empty.
function MatchConfig:fallbackKit(side)
    local fallback = nil
    if type(self.raw.fallbackKit) == "table" then
        fallback = self.raw.fallbackKit[side]
    end
    if type(fallback) ~= "string" or fallback == "" then
        return nil
    end
    return fallback
end

-- Fallback kits for Kyber teams 1 and 2 as sent to the AI hook ("" when unset).
function MatchConfig:fallbackKitsByTeam()
    local fb = type(self.raw.fallbackKit) == "table" and self.raw.fallbackKit or {}
    return fb[self:sideForTeam(1)] or "", fb[self:sideForTeam(2)] or ""
end

-- Revoked unlock bits for a side (the "any" list when side is nil or has no list); nil when none are configured.
function MatchConfig:revokedUnlocksFor(side)
    local revoked = self.raw.revokedUnlocks
    if type(revoked) ~= "table" then
        return nil
    end
    local list = side and revoked[side] or revoked.any
    if type(list) ~= "table" then
        return nil
    end
    return list
end

-- True when the config carries a revokedUnlocks table.
function MatchConfig:hasRevokedUnlocks()
    return type(self.raw.revokedUnlocks) == "table"
end

-- Match stage for the event body; anything unexpected becomes "unknown".
function MatchConfig:stage()
    local stage = self.raw.stage
    if stage ~= "ground" and stage ~= "orbit" and stage ~= "unknown" then
        return "unknown"
    end
    return stage
end

return MatchConfig
