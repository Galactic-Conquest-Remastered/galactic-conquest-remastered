-- Lowers each mode's MinPlayersToStart in Online/GameSettingsContainer via PF_GameMode_Controller on partition load.

local Lobby = require("gc/lobby")

local Preround = {}

Preround.CONTROLLER = "gameplay/gamemodes/shared/pf_gamemode_controller"
Preround.SETTINGS_CONTAINER = "online/gamesettingscontainer"
-- ModeC (Jetpack Cargo) has no Online/GameSettingsContainer node; PF_GameMode_Controller feeds it a hardcoded IntEntityData(10).
Preround.MODEC_DEFAULT = 10

-- True when a GameSettingNode holds a mode's minimum player count to end preround.
function Preround.isMinPlayersNode(node)
    if node == nil then
        return false
    end
    local ok, name = pcall(function()
        return node.SettingName
    end)
    return ok and type(name) == "string" and string.find(string.lower(name), "minplayerstostart", 1, true) ~= nil
end

-- Sets DefaultValue on one MinPlayersToStart node; returns 1 when updated, 0 otherwise.
function Preround.patchNode(node, threshold)
    if not Preround.isMinPlayersNode(node) then
        return 0
    end
    local want = tostring(threshold)
    local ok = pcall(function()
        node.DefaultValue = want
    end)
    return ok and 1 or 0
end

-- Recursively patches every MinPlayersToStart GameSettingNode inside a GameSettingsContainer tree.
function Preround.patchContainer(root, threshold)
    if root == nil then
        return 0
    end
    local changed = Preround.patchNode(root, threshold)
    local ok, children = pcall(function()
        return root.GameSettings
    end)
    if ok and children ~= nil then
        for index = 1, #children do
            changed = changed + Preround.patchContainer(children[index], threshold)
        end
    end
    return changed
end

-- Patches every GameSettingsEntityData MinPlayersToStart node and ModeC's hardcoded IntEntityData(10) in PF_GameMode_Controller.
function Preround.patchController(blueprint, threshold)
    if blueprint == nil then
        return 0
    end
    local ok, objects = pcall(function()
        return blueprint.Objects
    end)
    if not ok or objects == nil then
        return 0
    end
    local changed = 0
    for index = 1, #objects do
        local object = objects[index]
        if object ~= nil then
            if object:Is("GameSettingsEntityData") then
                local okS, setting = pcall(function()
                    return object.GameSetting
                end)
                if okS and setting ~= nil then
                    changed = changed + Preround.patchNode(setting, threshold)
                end
            elseif object:Is("IntEntityData") then
                local okD, defaultValue = pcall(function()
                    return object.DefaultValue
                end)
                if okD and defaultValue == Preround.MODEC_DEFAULT then
                    local okW = pcall(function()
                        object.DefaultValue = threshold
                    end)
                    if okW then
                        changed = changed + 1
                    end
                end
            end
        end
    end
    return changed
end

-- Hooks ResourceManager:PartitionLoaded to rewrite MinPlayersToStart to the active session's preround threshold.
function Preround.install(eventManager, getConfig, onPartitionPatched)
    eventManager.Listen("ResourceManager:PartitionLoaded", function(name, instance)
        if instance == nil or type(name) ~= "string" then
            return
        end
        local key = string.lower(name)
        if key ~= Preround.CONTROLLER and key ~= Preround.SETTINGS_CONTAINER then
            return
        end
        local threshold = Lobby.preroundThreshold(getConfig())
        local patched = 0
        if key == Preround.CONTROLLER then
            patched = Preround.patchController(instance, threshold)
        else
            patched = Preround.patchContainer(instance, threshold)
        end
        if type(onPartitionPatched) == "function" then
            onPartitionPatched()
        end
        print("gc-conquest: preround " .. key .. " threshold=" .. threshold .. " patched=" .. patched)
    end)
end

return Preround
