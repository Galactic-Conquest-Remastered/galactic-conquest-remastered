-- Reinforcement stock for one match: start counts, live remaining counts, and limited-kit deaths per side and item.

local Json = require("common/json")

local Ledger = {}
Ledger.__index = Ledger

local SIDES = { "a", "b" }

-- Copies a config budget, keeping only non-negative numeric counts (floored) under string keys.
local function copyBudget(src)
    local out = { a = {}, b = {} }
    if type(src) ~= "table" then
        return out
    end
    for _, side in ipairs(SIDES) do
        local row = src[side]
        if type(row) == "table" then
            for key, count in pairs(row) do
                if type(key) == "string" and type(count) == "number" and count >= 0 then
                    out[side][key] = math.floor(count)
                end
            end
        end
    end
    return out
end

-- New ledger whose start and remaining counts both come from the config budget.
function Ledger.new(budget)
    return setmetatable({
        initial = copyBudget(budget),
        remaining = copyBudget(budget),
        deaths = { a = {}, b = {} },
    }, Ledger)
end

-- Sets an item to 0 on every side that budgets it (the GC_FORCE_ZERO dev switch); returns those sides.
function Ledger:forceZero(itemId)
    local sides = {}
    for _, side in ipairs(SIDES) do
        if type(self.remaining[side]) == "table" and self.remaining[side][itemId] ~= nil then
            self.remaining[side][itemId] = 0
            if type(self.initial[side]) == "table" then
                self.initial[side][itemId] = 0
            end
            sides[#sides + 1] = side
        end
    end
    return sides
end

-- True when either side has any budget entry.
function Ledger:hasBudget()
    for _, side in ipairs(SIDES) do
        for _ in pairs(self.remaining[side]) do
            return true
        end
    end
    return false
end

-- Start count for one side and item, or nil when unbudgeted.
function Ledger:start(side, itemId)
    return self.initial[side][itemId]
end

-- Remaining count for one side and item, or nil when unbudgeted.
function Ledger:left(side, itemId)
    return self.remaining[side] and self.remaining[side][itemId]
end

-- Takes one from a positive remaining count; returns the new count, or nil when nothing was taken.
function Ledger:consume(side, itemId)
    local left = self.remaining[side][itemId]
    if type(left) ~= "number" or left <= 0 then
        return nil
    end
    self.remaining[side][itemId] = left - 1
    return left - 1
end

-- Records a death of a limited kit whose start count is positive; returns whether it was recorded.
function Ledger:recordDeath(side, itemId)
    local start = self.initial[side][itemId]
    if type(start) ~= "number" or start <= 0 then
        return false
    end
    self.deaths[side][itemId] = (self.deaths[side][itemId] or 0) + 1
    return true
end

-- Calls visit(side, itemId) for every budgeted item whose remaining count is at or below zero.
function Ledger:eachExhausted(visit)
    for _, side in ipairs(SIDES) do
        for itemId, left in pairs(self.remaining[side]) do
            if type(itemId) == "string" and type(left) == "number" and left <= 0 then
                visit(side, itemId)
            end
        end
    end
end

-- Remaining and consumed tables for the match-end body; only spawns that ended in a death count as consumed.
function Ledger:report()
    local remaining = { a = Json.object(), b = Json.object() }
    local used = { a = Json.object(), b = Json.object() }
    for _, side in ipairs(SIDES) do
        local listed = {}
        for key in pairs(self.initial[side]) do
            listed[#listed + 1] = key
        end
        table.sort(listed)
        for _, key in ipairs(listed) do
            local start = self.initial[side][key] or 0
            local left = self.remaining[side][key] or 0
            remaining[side][key] = left
            local spent = math.max(0, start - left)
            used[side][key] = math.min(self.deaths[side][key] or 0, spent)
        end
    end
    return remaining, used
end

return Ledger
