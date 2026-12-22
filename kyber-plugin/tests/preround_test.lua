-- Tests Preround MinPlayersToStart patching on Online/GameSettingsContainer and PF_GameMode_Controller.

local T = require("testing")
local MatchConfig = require("gc/match_config")
local Preround = require("gc/preround")

-- Fake GameSettingNode with optional child GameSettings.
local function settingNode(name, defaultValue, children)
    return {
        SettingName = name,
        DefaultValue = defaultValue,
        GameSettings = children or {},
    }
end

-- Fake Frostbite object exposing :Is(typeName).
local function fakeObject(typeName, fields)
    local obj = fields or {}
    function obj:Is(wanted)
        return wanted == typeName
    end
    return obj
end

-- Fake EventManager that records listeners and fires one event.
local function fakeEvents()
    local listeners = {}
    return {
        Listen = function(name, handler)
            listeners[name] = listeners[name] or {}
            listeners[name][#listeners[name] + 1] = handler
        end,
        fire = function(name, ...)
            for _, handler in ipairs(listeners[name] or {}) do
                handler(...)
            end
        end,
    }
end

T.test("preround: patchContainer rewrites only MinPlayersToStart nodes recursively", function()
    local sup = settingNode("GameMode_CapitalSupremacy_MinPlayersToStart", "20")
    local ga = settingNode("GameMode_PlanetaryBattles_MinPlayersToStart", "20")
    local mode9 = settingNode("Mode9MinPlayersToStart", "2")
    local unrelated = settingNode("GameMode_PlanetaryBattles_SpecialMaxCount", "10")
    local tree = settingNode("Root", "", {
        settingNode("GameMode", "", { sup, ga, unrelated }),
        settingNode("PvE", "", { mode9 }),
    })
    T.eq(Preround.patchContainer(tree, 2), 3)
    T.eq(sup.DefaultValue, "2")
    T.eq(ga.DefaultValue, "2")
    T.eq(mode9.DefaultValue, "2")
    T.eq(unrelated.DefaultValue, "10")
end)

T.test("preround: patchController rewrites GameSettingsEntityData MinPlayersToStart and ModeC IntEntityData(10)", function()
    local strike = settingNode("GameMode_Strike_MinPlayersToStart", "4")
    local space = settingNode("GameMode_SpaceBattles_MinPlayersToStart", "10")
    local timer = settingNode("LobbyTimeToStart_SkillPoints", "45")
    local modeC = fakeObject("IntEntityData", { DefaultValue = 10 })
    local otherInt = fakeObject("IntEntityData", { DefaultValue = 20 })
    local blueprint = {
        Objects = {
            fakeObject("GameSettingsEntityData", { GameSetting = strike }),
            fakeObject("GameSettingsEntityData", { GameSetting = space }),
            fakeObject("GameSettingsEntityData", { GameSetting = timer }),
            modeC,
            otherInt,
        },
    }
    T.eq(Preround.patchController(blueprint, 2), 3)
    T.eq(strike.DefaultValue, "2")
    T.eq(space.DefaultValue, "2")
    T.eq(timer.DefaultValue, "45")
    T.eq(modeC.DefaultValue, 2)
    T.eq(otherInt.DefaultValue, 20)
end)

T.test("preround: install patches container and controller case-insensitively using active threshold", function()
    local events = fakeEvents()
    local active = MatchConfig.new({})
    Preround.install(events, function()
        return active
    end)

    local sup = settingNode("GameMode_CapitalSupremacy_MinPlayersToStart", "20")
    local container = settingNode("Root", "", { sup })
    events.fire("ResourceManager:PartitionLoaded", "Online/GameSettingsContainer", container)
    T.eq(sup.DefaultValue, "2")

    local other = settingNode("GameMode_Blast_MinPlayersToStart", "4")
    events.fire("ResourceManager:PartitionLoaded", "Gameplay/GameModes/Other", settingNode("Root", "", { other }))
    T.eq(other.DefaultValue, "4")

    active = MatchConfig.new({ holdForPlayers = 4 })
    local controller = {
        Objects = {
            fakeObject("GameSettingsEntityData", { GameSetting = sup }),
        },
    }
    events.fire("ResourceManager:PartitionLoaded", "Gameplay/GameModes/Shared/PF_GameMode_Controller", controller)
    T.eq(sup.DefaultValue, "4")
end)
