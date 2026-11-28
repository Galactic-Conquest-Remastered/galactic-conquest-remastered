-- Tests the bots' own pool: which sides get one and what it copies from the purchased budget.

local T = require("testing")
local BotPool = require("gc/bot_pool")
local MatchConfig = require("gc/match_config")
local Scenarios = require("scenarios")

-- The scenario base config with only side a seated, as in singleplayer with the AI on b.
local function singleplayerConfig()
    local raw = Scenarios.baseConfig()
    raw.players = { { playerID = "0", name = "Ada", side = "a" } }
    raw.budget.a.extra = 9
    return MatchConfig.new(raw)
end

T.test("bot pool: a side with players copies reinforcements and vehicles and zeroes heroes", function()
    local raw = Scenarios.baseConfig()
    raw.players = { { playerID = "0", name = "Ada", side = "a" } }
    raw.budget.a.atst = 3
    T.eq(BotPool.budget(MatchConfig.new(raw)).a, { death = 2, vader = 0, atst = 3 })
end)

T.test("bot pool: a side without players has none, so its bots spend the purchased stock", function()
    local config = singleplayerConfig()
    T.eq(BotPool.budget(config).b, {})
    T.eq(BotPool.covers(config, "a"), true)
    T.eq(BotPool.covers(config, "b"), false)
end)

T.test("bot pool: an unlimited reinforcement stays unlimited and locked units are left out", function()
    local raw = Scenarios.baseConfig()
    raw.budget.a.death = nil
    local budget = BotPool.budget(MatchConfig.new(raw))
    T.eq(budget.a.death, nil)
    T.eq(budget.a["__locked:clones:arc"], nil)
    T.eq(budget.b, { trooper = 3, luke = 0 })
end)
