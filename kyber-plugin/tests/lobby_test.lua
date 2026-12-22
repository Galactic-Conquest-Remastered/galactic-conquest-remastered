-- Tests seat caps, bot fill targets, and the live/env/config knob order.

local T = require("testing")
local Lobby = require("gc/lobby")
local MatchConfig = require("gc/match_config")

-- Runs body with os.getenv and the gc-live module replaced, then restores both.
local function withKnobs(envVars, live, body)
    local realGetenv = os.getenv
    package.preload["gc-live"] = function()
        return live
    end
    os.getenv = function(name)
        return envVars[name]
    end
    local ok, err = pcall(body)
    os.getenv = realGetenv
    package.preload["gc-live"] = nil
    package.loaded["gc-live"] = nil
    if not ok then
        error(err, 0)
    end
end

T.test("lobby: team caps split the seat cap and stop at 32", function()
    T.eq({ Lobby.teamCaps(40) }, { 20, 20 })
    T.eq({ Lobby.teamCaps(21) }, { 10, 11 })
    T.eq({ Lobby.teamCaps(64) }, { 32, 32 })
    T.eq({ Lobby.teamCaps(70) }, { 32, 32 })
end)

T.test("lobby: fill targets per mode", function()
    local capacity = MatchConfig.new({ botFillCapacity = true, botFillTeams = true })
    T.eq({ Lobby.fillTargets(capacity, 10, 10, 3, 12) }, { 7, 0 })
    local teams = MatchConfig.new({ botFillTeams = true })
    T.eq({ Lobby.fillTargets(teams, 10, 10, 3, 6) }, { 3, 0 })
    T.eq({ Lobby.fillTargets(teams, 4, 10, 1, 6) }, { 5, 0 }, "the smaller team passes its cap to match")
    T.eq({ Lobby.fillTargets(teams, 20, 20, 30, 5) }, { 0, 25 }, "30v5 in a 40-player battle becomes 30v30")
    T.eq({ Lobby.fillTargets(teams, 20, 20, 40, 0) }, { 0, 32 }, "evening up stops at the engine's 32")
    T.eq({ Lobby.fillTargets(MatchConfig.new({}), 10, 10, 0, 0) }, { 0, 0 })
end)

T.test("lobby: a vanilla battle size fills to the mode's size, then only evens the sides", function()
    local vanilla = MatchConfig.new({ botFillCapacity = true, battleSize = "vanilla" })
    T.eq({ Lobby.fillTargets(vanilla, 4, 4, 3, 3) }, { 1, 1 }, "7v7 in an 8v8 gets one bot each")
    T.eq({ Lobby.fillTargets(vanilla, 4, 4, 5, 5) }, { 0, 0 }, "10v10 in an 8v8 gets none")
    T.eq({ Lobby.fillTargets(vanilla, 4, 4, 5, 4) }, { 0, 1 }, "10v9 in an 8v8 gets one to even it")
    T.eq({ Lobby.fillTargets(vanilla, 20, 20, 10, 10) }, { 10, 10 }, "10v10 in Supremacy fills to 20v20")
    T.eq({ Lobby.fillTargets(vanilla, 20, 20, 33, 0) }, { 0, 32 }, "evening up stops at the team cap")
    local custom = MatchConfig.new({ botFillCapacity = true, battleSize = "custom" })
    T.eq({ Lobby.fillTargets(custom, 4, 4, 5, 4) }, { 0, 0 }, "a custom size never passes the cap")
end)

T.test("lobby: seat cap prefers gc-live, then env, then config, then 40, clamped to 64", function()
    local config = MatchConfig.new({ maxPlayers = 24 })
    withKnobs({}, {}, function()
        T.eq(Lobby.battleMaxPlayers(config), 24)
        T.eq(Lobby.battleMaxPlayers(MatchConfig.new({})), 40)
    end)
    withKnobs({ KYBER_SERVER_MAX_PLAYERS = "30" }, {}, function()
        T.eq(Lobby.battleMaxPlayers(config), 30)
    end)
    withKnobs({ GC_MAX_PLAYERS = "90", KYBER_SERVER_MAX_PLAYERS = "30" }, {}, function()
        T.eq(Lobby.battleMaxPlayers(config), 64)
    end)
    withKnobs({ GC_MAX_PLAYERS = "30" }, { maxPlayers = 12.5 }, function()
        T.eq(Lobby.battleMaxPlayers(config), 12)
    end)
end)

T.test("lobby: hold threshold prefers gc-live, then env, then config", function()
    local config = MatchConfig.new({ holdForPlayers = 4 })
    withKnobs({}, {}, function()
        T.eq(Lobby.holdForPlayers(config), 4)
        T.eq(Lobby.fakeHumans(), 0)
    end)
    withKnobs({ GC_HOLD_FOR_PLAYERS = "2", GC_FAKE_HUMANS = "3" }, {}, function()
        T.eq(Lobby.holdForPlayers(config), 2)
        T.eq(Lobby.fakeHumans(), 3)
    end)
    withKnobs({ GC_HOLD_FOR_PLAYERS = "2" }, { holdForPlayers = 0, fakeHumans = 1 }, function()
        T.eq(Lobby.holdForPlayers(config), 0)
        T.eq(Lobby.fakeHumans(), 1)
    end)
end)

T.test("lobby: preround threshold is 2 in both multiplayer and singleplayer, and respects higher holdForPlayers", function()
    withKnobs({}, {}, function()
        T.eq(Lobby.preroundThreshold(MatchConfig.new({})), 2)
        T.eq(Lobby.preroundThreshold(MatchConfig.new({ singleplayer = true })), 2)
        T.eq(Lobby.preroundThreshold(MatchConfig.new({ holdForPlayers = 4 })), 4)
        T.eq(Lobby.preroundThreshold(MatchConfig.new({ singleplayer = true, holdForPlayers = 3 })), 3)
        T.eq(Lobby.preroundThreshold(MatchConfig.new({ holdForPlayers = 1 })), 2)
    end)
    withKnobs({ GC_HOLD_FOR_PLAYERS = "6" }, {}, function()
        T.eq(Lobby.preroundThreshold(MatchConfig.new({})), 6)
    end)
end)

T.test("lobby: applyLobbyThreshold updates Whiteshark settings and console commands", function()
    local LobbyControl = require("gc/lobby_control")
    local realConsole = _G.Console
    local commands = {}
    local ws = { LobbyThreshold = 0, MaxTeamSizeDifference = -1 }
    _G.Console = {
        GetSettings = function(name)
            return name == "Whiteshark" and ws or nil
        end,
        Execute = function(cmd)
            commands[#commands + 1] = cmd
        end,
    }
    local ok, err = pcall(function()
        local ctrl = LobbyControl.new()
        withKnobs({}, {}, function()
            ctrl:applyLobbyThreshold(MatchConfig.new({}))
            T.eq(ws.LobbyThreshold, 2)
            T.eq(ws.MaxTeamSizeDifference, -1)
            T.eq(commands, { "Whiteshark.LobbyThreshold 2", "Whiteshark.MaxTeamSizeDifference -1" })

            commands = {}
            ctrl:applyLobbyThreshold(MatchConfig.new({ singleplayer = true }))
            T.eq(ws.LobbyThreshold, 2)
            T.eq(ws.MaxTeamSizeDifference, -1)
            T.eq(commands, { "Whiteshark.LobbyThreshold 2", "Whiteshark.MaxTeamSizeDifference -1" })

            commands = {}
            ctrl:applyLobbyThreshold(MatchConfig.new({ holdForPlayers = 5 }))
            T.eq(ws.LobbyThreshold, 5)
            T.eq(ws.MaxTeamSizeDifference, -1)
            T.eq(commands, { "Whiteshark.LobbyThreshold 5", "Whiteshark.MaxTeamSizeDifference -1" })
        end)
    end)
    _G.Console = realConsole
    if not ok then
        error(err, 0)
    end
end)
