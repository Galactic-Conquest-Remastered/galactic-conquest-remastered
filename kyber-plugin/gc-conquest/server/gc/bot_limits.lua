-- Bot spawn limits written into the game's own kit limits (Console.SetBotLimits): how many bot reinforcements and
-- vehicles may be alive at once (humans alive in that category count toward it) and how much stock bots may still spawn.

local MatchConfig = require("gc/match_config")
local PlayerView = require("gc/player_view")

local BotLimits = {}
BotLimits.__index = BotLimits

local REINFORCEMENTS = "reinforcements"
local VEHICLES = "vehicles"
local HEROES = "heroes"

-- New limit state for one match.
function BotLimits.new(config)
    return setmetatable({
        config = config,
        aliveByPlayer = {},
        snapshot = {},
        lastSignature = { [1] = "", [2] = "" },
    }, BotLimits)
end

-- True when Kyber.dll can take bot limits.
function BotLimits.available()
    return Console ~= nil and Console.SetBotLimits ~= nil
end

-- Every kit path of both sides' units, for Console.GetKitLimitations.
function BotLimits:allAssetPaths()
    local seen, paths = {}, {}
    for _, side in ipairs(MatchConfig.SIDES) do
        for _, unit in ipairs(self.config:sideUnits(side)) do
            for _, asset in ipairs(unit.assetNames or {}) do
                if type(asset) == "string" and asset ~= "" and not seen[asset] then
                    seen[asset] = true
                    paths[#paths + 1] = asset
                end
            end
        end
    end
    return paths
end

-- Reads the game's live kit limits per team; keeps the last good read when the call fails.
function BotLimits:refresh()
    if Console == nil or Console.GetKitLimitations == nil then
        return
    end
    local paths = self:allAssetPaths()
    if #paths == 0 then
        return
    end
    local ok, snap = pcall(Console.GetKitLimitations, paths)
    if ok and type(snap) == "table" then
        self.snapshot = snap
    end
end

-- The team's limit rows for a unit's kits, split into bot-only rows and rows humans spawn from.
function BotLimits:rowsFor(teamId, unit)
    local team = self.snapshot[teamId]
    local kits = type(team) == "table" and type(team.kits) == "table" and team.kits or {}
    local botRows, playerRows = {}, {}
    for _, asset in ipairs(unit.assetNames or {}) do
        local row = kits[asset]
        if type(row) == "table" and type(row.max) == "number" then
            if row.bot == true then
                botRows[#botRows + 1] = row
            else
                playerRows[#playerRows + 1] = row
            end
        end
    end
    return botRows, playerRows
end

-- The alive max of a team's limit group, or nil when unknown.
function BotLimits:groupMax(teamId, group)
    local team = self.snapshot[teamId]
    local groups = type(team) == "table" and team.groups or nil
    local max = type(groups) == "table" and type(group) == "number" and groups[group] or nil
    return type(max) == "number" and max > 0 and max or nil
end

-- Records a spawn (human or bot) for alive counting; returns the team whose limits changed, or nil.
function BotLimits:onSpawn(player, team, itemId, category, isBot)
    local key = PlayerView.trackKey(player)
    local prev = self.aliveByPlayer[key]
    if itemId == nil or (team ~= 1 and team ~= 2) then
        self.aliveByPlayer[key] = nil
        return prev and prev.team or nil
    end
    self.aliveByPlayer[key] = { team = team, itemId = itemId, category = category, isBot = isBot == true }
    return team
end

-- Clears a killed or departed player from the alive count; returns their team when they held a limited kit.
function BotLimits:onGone(player)
    local key = PlayerView.trackKey(player)
    local prev = self.aliveByPlayer[key]
    self.aliveByPlayer[key] = nil
    return prev and prev.team or nil
end

-- Drops alive entries of players who are gone, dead, or on another team.
function BotLimits:reconcile()
    local list = PlayerView.all()
    if list == nil then
        return
    end
    local live = {}
    for _, player in ipairs(list) do
        live[PlayerView.trackKey(player)] = player
    end
    for key, entry in pairs(self.aliveByPlayer) do
        local player = live[key]
        if player == nil or not PlayerView.isAlive(player) or PlayerView.team(player, 0) ~= entry.team then
            self.aliveByPlayer[key] = nil
        end
    end
end

-- Players alive on teamId: as itemId (when given), else as any unit of category; humans or bots only.
function BotLimits:alive(teamId, itemId, bots, category)
    local count = 0
    for _, entry in pairs(self.aliveByPlayer) do
        if entry.team == teamId and entry.isBot == bots then
            if (itemId ~= nil and entry.itemId == itemId) or (itemId == nil and entry.category == category) then
                count = count + 1
            end
        end
    end
    return count
end

-- The alive caps bots on teamId get for a category before humans are subtracted, as perKit(unit) and perTeam(unit):
-- the singleplayer table for reinforcements, else the mode's own limits for the kits humans spawn from.
function BotLimits:baseCaps(teamId, category)
    local fixed = self.config:get("botCaps")
    if category == REINFORCEMENTS and type(fixed) == "table" and type(fixed.perKit) == "number" and type(fixed.perTeam) == "number" then
        return function()
            return fixed.perKit
        end, function()
            return fixed.perTeam
        end
    end
    -- The smallest real per-kit max among the unit's player kits (50 and 999 are placeholders of unused kits).
    local perKit = function(unit)
        local _, playerRows = self:rowsFor(teamId, unit)
        local best = nil
        for _, row in ipairs(playerRows) do
            if row.max > 0 and row.max < 50 then
                best = math.min(best or row.max, row.max)
            end
        end
        return best
    end
    local perTeam = function(unit)
        local _, playerRows = self:rowsFor(teamId, unit)
        for _, row in ipairs(playerRows) do
            local max = self:groupMax(teamId, row.group)
            if max ~= nil then
                return max
            end
        end
        return nil
    end
    return perKit, perTeam
end

-- Remaining simultaneous bot slots for `unit` on `teamId` under per-kit and per-team caps, or nil when uncapped.
function BotLimits:spawnSlots(teamId, unit)
    local slots = nil
    local aliveInKit = self:alive(teamId, unit.itemId, true) + self:alive(teamId, unit.itemId, false)
    if unit.category == REINFORCEMENTS or unit.category == VEHICLES then
        local botRows = self:rowsFor(teamId, unit)
        local perKit, perTeam = self:baseCaps(teamId, unit.category)
        local kitCap = perKit(unit) or (botRows[1] and botRows[1].max)
        if kitCap ~= nil then
            slots = math.max(0, kitCap - aliveInKit)
        end
        local teamCap = perTeam(unit)
        if teamCap ~= nil then
            local aliveInCat = self:alive(teamId, nil, true, unit.category) + self:alive(teamId, nil, false, unit.category)
            local teamSlots = math.max(0, teamCap - aliveInCat)
            slots = slots == nil and teamSlots or math.min(slots, teamSlots)
        end
    elseif unit.category == HEROES then
        local botRows = self:rowsFor(teamId, unit)
        if #botRows > 0 and type(botRows[1].max) == "number" and botRows[1].max > 0 then
            slots = math.max(0, botRows[1].max - aliveInKit)
        end
    end
    return slots
end

-- The kit and group caps for teamId's bots. allowed is false when bots there may not take reinforcements or
-- vehicles; heroCap is how many bot heroes may be alive on the team at once, nil for the game's own caps. The kit cap
-- closes once that many are alive; the group cap holds two bots that pick in the same instant.
function BotLimits:caps(match, teamId, allowed, heroCap)
    local side = self.config:sideForTeam(teamId)
    if side == nil then
        return nil, nil
    end
    local ledger = match:spendingLedger(side, true)
    local kitCaps, groupCaps = {}, {}
    for _, unit in ipairs(self.config:sideUnits(side)) do
        if not MatchConfig.isLockedUnitId(unit.itemId) then
            local botRows = self:rowsFor(teamId, unit)
            local left = ledger:left(side, unit.itemId)
            local stockCap = type(left) == "number" and (left <= 0 and 0 or self:alive(teamId, unit.itemId, true) + math.floor(left)) or nil
            local cap = nil
            if unit.category == REINFORCEMENTS or unit.category == VEHICLES then
                local perKit, perTeam = self:baseCaps(teamId, unit.category)
                local base = perKit(unit) or (botRows[1] and botRows[1].max)
                if base ~= nil then
                    cap = math.max(0, base - self:alive(teamId, unit.itemId, false))
                end
                local team = perTeam(unit)
                if team ~= nil then
                    local humans = self:alive(teamId, nil, false, unit.category)
                    for _, asset in ipairs(unit.assetNames) do
                        if type(asset) == "string" and asset ~= "" then
                            groupCaps[asset] = math.max(0, team - humans)
                        end
                    end
                end
                if not allowed then
                    cap = 0
                end
            elseif #botRows > 0 then
                cap = botRows[1].max
                if unit.category == HEROES and heroCap ~= nil then
                    cap = self:alive(teamId, nil, true, HEROES) >= heroCap and 0 or math.min(cap, heroCap)
                end
            end
            if unit.category == HEROES and heroCap ~= nil then
                for _, asset in ipairs(unit.assetNames) do
                    if type(asset) == "string" and asset ~= "" then
                        groupCaps[asset] = heroCap
                    end
                end
            end
            if stockCap ~= nil then
                cap = cap == nil and stockCap or math.min(cap, stockCap)
            end
            if cap ~= nil then
                for _, asset in ipairs(unit.assetNames) do
                    if type(asset) == "string" and asset ~= "" then
                        kitCaps[asset] = cap
                    end
                end
            end
        end
    end
    return kitCaps, groupCaps
end

-- Price percents for teamId's bot hero kits, every one at heroPricePercent; empty when it is nil.
function BotLimits:heroPrices(teamId, heroPricePercent)
    local prices = {}
    local side = self.config:sideForTeam(teamId)
    if heroPricePercent == nil or side == nil then
        return prices
    end
    for _, unit in ipairs(self.config:sideUnits(side)) do
        if unit.category == HEROES then
            for _, asset in ipairs(unit.assetNames or {}) do
                if type(asset) == "string" and asset ~= "" then
                    prices[asset] = heroPricePercent
                end
            end
        end
    end
    return prices
end

-- A stable text form of cap and price tables, for change detection and the log.
local function signature(kitCaps, groupCaps, prices)
    local parts = {}
    for _, caps in ipairs({ kitCaps, groupCaps, prices }) do
        local keys = {}
        for key in pairs(caps) do
            keys[#keys + 1] = key
        end
        table.sort(keys)
        for _, key in ipairs(keys) do
            parts[#parts + 1] = key .. "=" .. tostring(caps[key])
        end
        parts[#parts + 1] = "|"
    end
    return table.concat(parts, ";")
end

-- Sends teamId's caps, and its bot hero price percent (nil keeps the game's price), to Kyber.dll when they changed
-- since the last push (or force).
function BotLimits:push(match, teamId, allowed, heroCap, force, heroPricePercent)
    if not BotLimits.available() or (teamId ~= 1 and teamId ~= 2) then
        return
    end
    local kitCaps, groupCaps = self:caps(match, teamId, allowed, heroCap)
    if kitCaps == nil then
        return
    end
    local prices = self:heroPrices(teamId, heroPricePercent)
    local sig = signature(kitCaps, groupCaps, prices)
    if not force and sig == self.lastSignature[teamId] then
        return
    end
    self.lastSignature[teamId] = sig
    print("gc-conquest: bot limits team=" .. teamId .. " " .. sig)
    pcall(Console.SetBotLimits, teamId, kitCaps, groupCaps, prices)
end

return BotLimits
