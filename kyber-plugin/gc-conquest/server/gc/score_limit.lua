-- Test switch GC_BLAST_SCORE_LIMIT=<n>: rewrites Blast's kill target (stock 100) as its game-mode data loads, so test battles end sooner.

local ScoreLimit = {}

ScoreLimit.STOCK_TARGET = 100
ScoreLimit.STOCK_FIELD_VALUE = "Int32 100"

-- Blast (TeamDeathmatch) partitions holding the target: the state manager's IntEntity, and the interface fields the MP
-- and Logic prefabs pass down to it. The prefab fields win at runtime, so all three are rewritten.
ScoreLimit.STATE_MANAGER = "gameplay/gamemodes/teamdeathmatch/teamdeathmatchstatemanager"
ScoreLimit.PREFABS = {
    ["gameplay/gamemodes/teamdeathmatch/pf_teamdeathmatch_mp"] = true,
    ["gameplay/gamemodes/teamdeathmatch/pf_teamdeathmatch_logic"] = true,
}

-- The limit the environment asks for, or nil when unset or not a positive whole number.
function ScoreLimit.fromEnv(getenv)
    local value = tonumber((getenv or os.getenv)("GC_BLAST_SCORE_LIMIT") or "")
    if value == nil or value < 1 or value ~= math.floor(value) then
        return nil
    end
    return math.floor(value)
end

-- Sets each IntEntityData in `blueprint` that holds the stock target to `limit`; returns how many it changed.
function ScoreLimit.patch(blueprint, limit)
    local objects = blueprint.Objects
    local changed = 0
    for index = 1, #objects do
        local object = objects[index]
        if object ~= nil and object:Is("IntEntityData") and object.DefaultValue == ScoreLimit.STOCK_TARGET then
            object.DefaultValue = limit
            changed = changed + 1
        end
    end
    return changed
end

-- Sets each interface field of `blueprint` whose value is the stock target to `limit`; returns how many it changed.
function ScoreLimit.patchInterface(blueprint, limit)
    local interface = blueprint.Interface
    if interface == nil then
        return 0
    end
    local fields = interface.Fields
    local changed = 0
    for index = 1, #fields do
        local field = fields[index]
        if field ~= nil and field.Value == ScoreLimit.STOCK_FIELD_VALUE then
            field.Value = "Int32 " .. limit
            changed = changed + 1
        end
    end
    return changed
end

-- Patches Blast's game-mode data on load when the environment asks for a limit; registers nothing otherwise.
function ScoreLimit.install(eventManager, getenv)
    local limit = ScoreLimit.fromEnv(getenv)
    if limit == nil then
        return
    end
    eventManager.Listen("ResourceManager:PartitionLoaded", function(name, instance)
        if instance == nil or type(name) ~= "string" then
            return
        end
        local key = string.lower(name)
        if key == ScoreLimit.STATE_MANAGER then
            print("GC_BLAST_SCORE_LIMIT " .. limit .. " " .. key .. " patched=" .. ScoreLimit.patch(instance, limit))
        elseif ScoreLimit.PREFABS[key] then
            print("GC_BLAST_SCORE_LIMIT " .. limit .. " " .. key .. " patched=" .. ScoreLimit.patchInterface(instance, limit))
        end
    end)
end

return ScoreLimit
