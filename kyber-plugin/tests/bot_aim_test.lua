-- Tests gc/bot_aim against an engine that stores aim in single precision and a mod that re-rolls each team's value.

local T = require("testing")

-- A config answering only the aim keys.
local function config(values)
    return {
        get = function(_, key)
            return values[key]
        end,
    }
end

-- Runs body with a fake console; roll(team, value) is the mod writing a team value, writes counts the plugin's.
local function withEngine(body)
    local BotAim = require("gc/bot_aim")
    local saved = Console
    local settings = { AimNoiseScaleTeam1 = 1.0, AimNoiseScaleTeam2 = 1.0 }
    local engine = { writes = 0 }
    local function store(name, value)
        settings[name] = string.unpack("f", string.pack("f", value))
    end
    Console = {
        GetSettings = function()
            return settings
        end,
        Execute = function(command)
            local name, value = string.match(command, "^AutoPlayers%.(%S+) (%S+)$")
            engine.writes = engine.writes + 1
            store(name, tonumber(value))
        end,
    }
    engine.roll = function(teamId, value)
        store("AimNoiseScaleTeam" .. teamId, value)
    end
    engine.read = function(teamId)
        return settings["AimNoiseScaleTeam" .. teamId]
    end
    local ok, err = pcall(body, engine, BotAim.new(), BotAim)
    Console = saved
    if not ok then
        error(err, 0)
    end
end

-- Whether an engine value is the wanted one, within the mark's margin.
local function near(value, want)
    return math.abs(value - want) <= 2e-5 * math.max(want, 1e-9)
end

local EQUAL = { botAimNoiseScale = 3, botAimNoiseScaleTeam1 = 3, botAimNoiseScaleTeam2 = 3 }
local HARDER_ENEMY = { botAimNoiseScale = 3, botAimNoiseScaleTeam1 = 3, botAimNoiseScaleTeam2 = 1 }

T.test("bot aim: equal sliders and PvP never touch the mod's team values", function()
    for _, values in ipairs({ EQUAL, { botAimNoiseScale = 3 } }) do
        withEngine(function(engine, aim)
            engine.roll(1, 0.4)
            engine.roll(2, 0.05)
            aim:track(config(values))
            T.eq(engine.writes, 0)
        end)
    end
end)

T.test("bot aim: the team that differs follows every roll at its own scale, without compounding", function()
    withEngine(function(engine, aim)
        for _, roll in ipairs({ 0.9, 0.9, 0.05, 0.7 }) do
            engine.roll(1, roll)
            engine.roll(2, roll)
            aim:track(config(HARDER_ENEMY))
            aim:track(config(HARDER_ENEMY))
            T.ok(near(engine.read(2), roll / 3), "enemy at a third of " .. roll)
            T.ok(near(engine.read(1), roll), "player's team untouched at " .. roll)
        end
        T.eq(engine.writes, 4)
    end)
end)

T.test("bot aim: a roll equal to the value just written is still scaled", function()
    withEngine(function(engine, aim)
        local weaker = { botAimNoiseScale = 1, botAimNoiseScaleTeam1 = 1, botAimNoiseScaleTeam2 = 3 }
        engine.roll(2, 0.05)
        aim:track(config(weaker))
        engine.roll(2, 0.15)
        aim:track(config(weaker))
        T.ok(near(engine.read(2), 0.45), "0.15 rolled after 0.05 x 3")
    end)
end)

T.test("bot aim: a perfect player team stays perfect while the enemy keeps the mod's values", function()
    withEngine(function(engine, aim, BotAim)
        local perfect = { botAimNoiseScale = 0, botAimNoiseScaleTeam1 = 0, botAimNoiseScaleTeam2 = 4 }
        T.eq(BotAim.shared(config(perfect)), 4)
        engine.roll(1, 0.7)
        engine.roll(2, 0.7)
        aim:track(config(perfect))
        T.eq(engine.read(1), 0.0)
        T.ok(near(engine.read(2), 0.7), "enemy untouched")
    end)
end)

T.test("bot aim: the mod's value comes back once the sliders are equal again", function()
    withEngine(function(engine, aim)
        engine.roll(2, 0.9)
        aim:track(config(HARDER_ENEMY))
        aim:track(config(EQUAL))
        T.ok(near(engine.read(2), 0.9), "restored")
        aim:track(config(EQUAL))
        T.eq(engine.writes, 2)
    end)
end)
