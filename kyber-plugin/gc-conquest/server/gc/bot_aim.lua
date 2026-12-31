-- The campaign's bot aim (lower aims better). The engine multiplies the shared AimNoiseScale by one value per team,
-- which IOI and Battlefront+ re-roll every 15 seconds; a team whose aim differs gets its multiple of that value.

local BotAim = {}
BotAim.__index = BotAim

-- Marks a team value as written here, so a mod's roll that happens to equal the product is still seen as new.
BotAim.MARK = 1.00001

-- A whole aim setting from the config, or nil when it names none.
local function number(config, key)
    local value = config:get(key)
    if type(value) == "number" and value >= 0 then
        return math.floor(value)
    end
    return nil
end

-- The value for AutoPlayers.AimNoiseScale: the config's shared aim, or the larger team aim when the shared one is 0
-- so the other team can still miss.
function BotAim.shared(config)
    local shared = number(config, "botAimNoiseScale")
    if shared == 0 then
        shared = math.max(number(config, "botAimNoiseScaleTeam1") or 0, number(config, "botAimNoiseScaleTeam2") or 0)
    end
    return shared
end

-- A team's aim as a multiple of the shared value; 1 leaves the team's own value alone (always so in PvP).
function BotAim.scale(config, teamId)
    local shared = BotAim.shared(config)
    local aim = number(config, "botAimNoiseScaleTeam" .. teamId)
    if aim == nil or shared == nil or shared == 0 then
        return 1
    end
    return aim / shared
end

-- Process-lifetime state: the engine keeps the team values across levels.
function BotAim.new()
    return setmetatable({ factor = {}, written = {} }, BotAim)
end

-- Whether a team value read back is the one written here, allowing for the engine's single precision.
local function same(a, b)
    return b ~= nil and math.abs(a - b) <= 2e-6 * math.max(a, b)
end

-- Every tick: keeps each team at its scale times the newest value the game or a mod set.
function BotAim:track(config)
    if Console == nil or Console.GetSettings == nil or Console.Execute == nil then
        return
    end
    if next(self.written) == nil and BotAim.scale(config, 1) == 1 and BotAim.scale(config, 2) == 1 then
        return
    end
    local ok, settings = pcall(Console.GetSettings, "AutoPlayers")
    if not ok or settings == nil then
        return
    end
    for teamId = 1, 2 do
        local name = "AimNoiseScaleTeam" .. teamId
        local read, now = pcall(function()
            return settings[name]
        end)
        if read and type(now) == "number" then
            if not same(now, self.written[teamId]) then
                self.factor[teamId] = now
            end
            local scale = BotAim.scale(config, teamId)
            local target = self.factor[teamId]
            if scale ~= 1 then
                target = target * scale * BotAim.MARK
            end
            if not same(now, target) then
                pcall(Console.Execute, "AutoPlayers." .. name .. " " .. string.format("%.9g", target))
                self.written[teamId] = target
            end
        end
    end
end

return BotAim
