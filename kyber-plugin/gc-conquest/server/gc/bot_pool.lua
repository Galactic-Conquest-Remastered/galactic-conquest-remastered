-- The bots' own stock on sides with human players: the side's bot quota (config botBudget) of reinforcements and
-- vehicles, plus the heroes it unlocked for good; counted hero stock stays with players.

local MatchConfig = require("gc/match_config")

local BotPool = {}

-- Shop categories bots on a human side may spawn.
BotPool.COPIED_CATEGORIES = { reinforcements = true, vehicles = true }

-- True when bots on side draw from the bot pool: the side has campaign players.
function BotPool.covers(config, side)
    return config:hasRosterOnSide(side)
end

-- One side's bot budget: the config's bot quota for the side when it sends one; else (configs from before the bot
-- quota) the copied categories copy the budget and heroes are 0. Unlimited rows stay unlimited; the bot quota holds 0
-- for every hero but one unlocked for good.
local function sideBudget(config, side)
    local quota = config:get("botBudget")
    local budget = type(quota) == "table" and quota or config:get("budget")
    local row = type(budget) == "table" and type(budget[side]) == "table" and budget[side] or {}
    local out = {}
    for _, unit in ipairs(config:sideUnits(side)) do
        if not MatchConfig.isLockedUnitId(unit.itemId) then
            if BotPool.COPIED_CATEGORIES[unit.category] or (unit.category == "heroes" and type(quota) == "table") then
                out[unit.itemId] = row[unit.itemId]
            else
                out[unit.itemId] = 0
            end
        end
    end
    return out
end

-- The bot pool budget for every covered side, shaped like config.budget; uncovered sides are empty.
function BotPool.budget(config)
    local out = { a = {}, b = {} }
    for _, side in ipairs(MatchConfig.SIDES) do
        if BotPool.covers(config, side) then
            out[side] = sideBudget(config, side)
        end
    end
    return out
end

return BotPool
