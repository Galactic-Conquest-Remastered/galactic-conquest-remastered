-- Lobby numbers: player counts, the hold threshold, the seat cap, and bot fill targets (live file, env, then config).

local PlayerView = require("gc/player_view")

local Lobby = {}

Lobby.DEFAULT_MAX_PLAYERS = 40
Lobby.MAX_PLAYERS = 64
Lobby.TEAM_CAP = 32
Lobby.MIN_PLAYERS = 2

-- Mid-run overrides from server/gc-live.lua (rewritten from the host), or an empty table.
function Lobby.live()
    package.loaded["gc-live"] = nil
    local ok, live = pcall(require, "gc-live")
    if ok and type(live) == "table" then
        return live
    end
    return {}
end

-- First non-negative whole number among the live value, the env var, and the config value; else 0.
local function firstCount(liveValue, envName, configValue)
    if type(liveValue) == "number" and liveValue >= 0 then
        return math.floor(liveValue)
    end
    local fromEnv = envName and tonumber(os.getenv(envName) or "")
    if type(fromEnv) == "number" and fromEnv >= 0 then
        return math.floor(fromEnv)
    end
    if type(configValue) == "number" and configValue >= 0 then
        return math.floor(configValue)
    end
    return 0
end

-- Humans required before bots and timers start; 0 keeps production fill-on-load.
function Lobby.holdForPlayers(config)
    return firstCount(Lobby.live().holdForPlayers, "GC_HOLD_FOR_PLAYERS", config:get("holdForPlayers"))
end

-- Extra pretend humans for hold and fill tests (gc-live.fakeHumans or GC_FAKE_HUMANS).
function Lobby.fakeHumans()
    return firstCount(Lobby.live().fakeHumans, "GC_FAKE_HUMANS", nil)
end

-- Battle seat cap from host settings (not the campaign lobby size), clamped to 64.
function Lobby.battleMaxPlayers(config)
    local live = Lobby.live()
    if type(live.maxPlayers) == "number" and live.maxPlayers >= 1 then
        return math.min(Lobby.MAX_PLAYERS, math.floor(live.maxPlayers))
    end
    local fromEnv = tonumber(os.getenv("GC_MAX_PLAYERS") or os.getenv("KYBER_SERVER_MAX_PLAYERS") or "")
    if type(fromEnv) == "number" and fromEnv >= 1 then
        return math.min(Lobby.MAX_PLAYERS, math.floor(fromEnv))
    end
    local maxPlayers = config:get("maxPlayers")
    if type(maxPlayers) == "number" and maxPlayers >= 1 then
        return math.min(Lobby.MAX_PLAYERS, math.floor(maxPlayers))
    end
    return Lobby.DEFAULT_MAX_PLAYERS
end

-- Splits a seat cap across the two teams; 32 is the engine slider ceiling.
function Lobby.teamCaps(maxPlayers)
    local team1 = math.floor(maxPlayers / 2)
    local team2 = maxPlayers - team1
    return math.min(team1, Lobby.TEAM_CAP), math.min(team2, Lobby.TEAM_CAP)
end

-- Humans, bots, and humans on Kyber teams 1 and 2; fake humans count as humans on team 1.
function Lobby.countRoster()
    local humans, bots, team1, team2 = 0, 0, 0, 0
    if PlayerManager == nil then
        return humans, bots, team1, team2
    end
    local list = PlayerView.all()
    if list == nil then
        return humans, bots, team1, team2
    end
    for _, player in ipairs(list) do
        if PlayerView.isBot(player) then
            bots = bots + 1
        else
            humans = humans + 1
            local team = PlayerView.team(player, nil)
            if team == 1 then
                team1 = team1 + 1
            elseif team == 2 then
                team2 = team2 + 1
            end
        end
    end
    local fake = Lobby.fakeHumans()
    return humans + fake, bots, team1 + fake, team2
end

-- Humans PlayerManager knows, plus fake humans.
function Lobby.countHumans()
    local humans = Lobby.countRoster()
    return humans
end

-- True while a hold is configured and not enough humans have joined.
function Lobby.isHolding(config)
    local need = Lobby.holdForPlayers(config)
    return need > 0 and Lobby.countHumans() < need
end

-- Minimum total players the game's own preround requires (2 total = 1 per side, or holdForPlayers if higher).
function Lobby.preroundThreshold(config)
    return math.max(Lobby.MIN_PLAYERS, Lobby.holdForPlayers(config))
end

-- Bots to add per team. botFillCapacity: up to each team cap; with battleSize "vanilla" a team past its cap is
-- matched by the other instead (10v9 in an 8v8 gets one bot). botFillTeams: up to the larger human team, past the
-- team cap if needed. Nothing goes past the engine's 32 per team.
function Lobby.fillTargets(config, cap1, cap2, human1, human2)
    local larger = math.max(human1, human2)
    local target1, target2 = human1, human2
    if config:get("botFillCapacity") == true then
        target1, target2 = cap1, cap2
        if config:get("battleSize") == "vanilla" then
            target1 = math.min(Lobby.TEAM_CAP, math.max(cap1, larger))
            target2 = math.min(Lobby.TEAM_CAP, math.max(cap2, larger))
        end
    elseif config:get("botFillTeams") == true then
        target1, target2 = math.min(Lobby.TEAM_CAP, larger), math.min(Lobby.TEAM_CAP, larger)
    end
    return math.max(0, target1 - human1), math.max(0, target2 - human2)
end

return Lobby
