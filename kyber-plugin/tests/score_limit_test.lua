-- Tests the GC_BLAST_SCORE_LIMIT test switch: env parsing, the state manager and prefab patches, and that it stays off when unset.

local T = require("testing")
local ScoreLimit = require("gc/score_limit")

-- A stand-in DataContainer with a type name and fields, as Kyber's Lua wrapper exposes it.
local function container(typeName, fields)
    fields.Is = function(self, name)
        return name == typeName
    end
    return fields
end

-- An environment lookup that knows only GC_BLAST_SCORE_LIMIT.
local function env(value)
    return function(name)
        if name == "GC_BLAST_SCORE_LIMIT" then
            return value
        end
        return nil
    end
end

-- An EventManager stand-in that records listeners by event name.
local function events()
    local manager = { handlers = {} }
    manager.Listen = function(name, handler)
        manager.handlers[name] = handler
    end
    return manager
end

T.test("score limit: reads a positive whole number and ignores anything else", function()
    T.eq(ScoreLimit.fromEnv(env("10")), 10)
    T.eq(ScoreLimit.fromEnv(env(nil)), nil)
    T.eq(ScoreLimit.fromEnv(env("0")), nil)
    T.eq(ScoreLimit.fromEnv(env("2.5")), nil)
    T.eq(ScoreLimit.fromEnv(env("ten")), nil)
end)

T.test("score limit: rewrites only the stock-target IntEntity of the state manager", function()
    local target = container("IntEntityData", { DefaultValue = 100 })
    local other = container("IntEntityData", { DefaultValue = 5 })
    local counter = container("KillCounterEntityData", { DefaultValue = 100 })
    local blueprint = { Objects = { target, other, counter } }
    T.eq(ScoreLimit.patch(blueprint, 10), 1)
    T.eq({ target.DefaultValue, other.DefaultValue, counter.DefaultValue }, { 10, 5, 100 })
end)

T.test("score limit: patches Blast's state manager on load, case-insensitively, and nothing else", function()
    local manager = events()
    ScoreLimit.install(manager, env("10"))
    local blast = container("LogicPrefabBlueprint", { Objects = { container("IntEntityData", { DefaultValue = 100 }) } })
    local unrelated = container("LogicPrefabBlueprint", { Objects = { container("IntEntityData", { DefaultValue = 100 }) } })
    manager.handlers["ResourceManager:PartitionLoaded"]("Gameplay/GameModes/TeamDeathmatch/TeamDeathmatchStateManager", blast)
    manager.handlers["ResourceManager:PartitionLoaded"]("Gameplay/GameModes/Other/StateManager", unrelated)
    manager.handlers["ResourceManager:PartitionLoaded"](ScoreLimit.STATE_MANAGER, nil)
    T.eq(blast.Objects[1].DefaultValue, 10)
    T.eq(unrelated.Objects[1].DefaultValue, 100)
end)

T.test("score limit: rewrites the prefab interface field that carries the stock target", function()
    local target = { Value = "Int32 100" }
    local flag = { Value = "Boolean True" }
    local other = { Value = "Int32 5" }
    local prefab = container("LogicPrefabBlueprint", { Interface = { Fields = { flag, target, other } } })
    T.eq(ScoreLimit.patchInterface(prefab, 10), 1)
    T.eq({ flag.Value, target.Value, other.Value }, { "Boolean True", "Int32 10", "Int32 5" })
    T.eq(ScoreLimit.patchInterface(container("LogicPrefabBlueprint", {}), 10), 0)
end)

T.test("score limit: patches the MP and Logic prefabs on load", function()
    local manager = events()
    ScoreLimit.install(manager, env("10"))
    local mp = container("SpatialPrefabBlueprint", { Interface = { Fields = { { Value = "Int32 100" } } } })
    local logic = container("LogicPrefabBlueprint", { Interface = { Fields = { { Value = "Int32 100" } } } })
    manager.handlers["ResourceManager:PartitionLoaded"]("Gameplay/GameModes/TeamDeathmatch/PF_TeamDeathmatch_MP", mp)
    manager.handlers["ResourceManager:PartitionLoaded"]("Gameplay/GameModes/TeamDeathmatch/PF_TeamDeathmatch_Logic", logic)
    T.eq({ mp.Interface.Fields[1].Value, logic.Interface.Fields[1].Value }, { "Int32 10", "Int32 10" })
end)

T.test("score limit: registers no listener when the switch is unset", function()
    local manager = events()
    ScoreLimit.install(manager, env(nil))
    T.eq(manager.handlers["ResourceManager:PartitionLoaded"], nil)
end)
