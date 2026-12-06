-- Fake Kyber server globals that record every call the gc-conquest plugin makes.

local FakeKyber = {}
FakeKyber.__index = FakeKyber

-- Serializes a value with sorted table keys so traces compare byte for byte.
local function describe(value)
    local kind = type(value)
    if kind == "string" then
        return string.format("%q", value)
    end
    if kind ~= "table" then
        return tostring(value)
    end
    local keys = {}
    for key in pairs(value) do
        keys[#keys + 1] = key
    end
    table.sort(keys, function(left, right)
        return tostring(left) < tostring(right)
    end)
    local parts = {}
    for _, key in ipairs(keys) do
        parts[#parts + 1] = tostring(key) .. "=" .. describe(value[key])
    end
    return "{" .. table.concat(parts, ",") .. "}"
end
FakeKyber.describe = describe

-- Builds a fake ServerPlayer whose methods record into the shared trace.
local function newPlayer(env, fields)
    local player = {}
    for key, value in pairs(fields) do
        player[key] = value
    end
    -- Kyber's per-client handle (the engine player's address): one per player added.
    env.nextHandle = (env.nextHandle or 4096) + 8
    if player.handle == nil then
        player.handle = env.nextHandle
    end
    local label = tostring(fields.name)
    -- ServerPlayer methods; each records its call under the player name.
    function player:SendChatMessage(line)
        env:record("chat " .. label .. " " .. line)
    end
    function player:SetCustomizationAsset(asset)
        env:record("SetCustomizationAsset " .. label .. " " .. tostring(asset))
        if env.failCustomization then
            error("customization rejected")
        end
    end
    function player:SetBattlepoints(points)
        env:record("SetBattlepoints " .. label .. " " .. tostring(points))
        self.battlepoints = points
    end
    function player:SetTeam(team)
        env:record("SetTeam " .. label .. " " .. tostring(team))
        self.team = team
    end
    function player:SetRevokedUnlocks(revoked)
        env:record("SetRevokedUnlocks " .. label .. " " .. describe(revoked))
    end
    function player:DumpAbilities()
        env:record("DumpAbilities " .. label)
    end
    return player
end

-- Fake socket that connects after one poll and answers with the configured status line.
local function newSocket(env)
    local sock = { polls = 0 }
    function sock:PollConnectionStatus()
        self.polls = self.polls + 1
        if env.socketFails then
            return 2
        end
        if env.socketStalls then
            return 0
        end
        return self.polls >= 2 and 1 or 0
    end
    function sock:Send(request)
        env:record("socket send " .. request)
    end
    function sock:Recv(_)
        if env.recvThrows > 0 then
            env.recvThrows = env.recvThrows - 1
            error("recv failed")
        end
        if env.recvStalls then
            return nil
        end
        if env.inbound[1] ~= nil then
            return table.remove(env.inbound, 1)
        end
        return env.httpReply
    end
    function sock:Close()
        env:record("socket close")
    end
    return sock
end

-- Creates a fresh recorder with its own players, env vars, and settings.
function FakeKyber.new()
    local env = setmetatable({
        trace = {},
        handlers = {},
        players = {},
        envVars = {},
        ioiLoaded = false,
        kitLimitations = {},
        httpReply = "HTTP/1.1 200 OK\r\n\r\n",
        -- Chunks a socket reads before the HTTP reply, oldest first (the master's link lines).
        inbound = {},
        socketFails = false,
        -- A connect that never completes, and a read that never answers.
        socketStalls = false,
        recvStalls = false,
        -- How many Recv calls throw before reads work again.
        recvThrows = 0,
        failCustomization = false,
    }, FakeKyber)
    return env
end

-- Appends one line to the trace.
function FakeKyber:record(line)
    self.trace[#self.trace + 1] = line
end

-- Adds a player to PlayerManager and returns it.
function FakeKyber:addPlayer(fields)
    local player = newPlayer(self, fields)
    self.players[#self.players + 1] = player
    return player
end

-- Removes a player from PlayerManager.
function FakeKyber:removePlayer(player)
    for index, candidate in ipairs(self.players) do
        if candidate == player then
            table.remove(self.players, index)
            return
        end
    end
end

-- Fires one plugin event the way Kyber's EventManager does.
function FakeKyber:fire(name, ...)
    local list = self.handlers[name]
    if list == nil then
        return
    end
    for _, handler in ipairs(list) do
        handler(...)
    end
end

-- Installs the fake globals, print, os.getenv, and the Kyber require mapping for one plugin root.
function FakeKyber:install(pluginRoot, files)
    local env = self
    EventManager = {
        Listen = function(name, handler)
            env.handlers[name] = env.handlers[name] or {}
            local list = env.handlers[name]
            list[#list + 1] = handler
        end,
    }
    -- Player list; a copy so handlers may add or remove players while iterating.
    PlayerManager = {
        GetPlayers = function()
            local copy = {}
            for index, player in ipairs(env.players) do
                copy[index] = player
            end
            return copy
        end,
    }
    -- Console functions the plugin calls; each records its arguments.
    Console = {
        PushReinforcements = function(line)
            env:record("PushReinforcements " .. line)
        end,
        PushLocalChat = function(line)
            env:record("PushLocalChat " .. line)
        end,
        SetStarCardLevels = function(team1, team2)
            env:record("SetStarCardLevels " .. tostring(team1) .. " " .. tostring(team2))
        end,
        SetTeamKitQuotas = function(team, quotas)
            env:record("SetTeamKitQuotas " .. tostring(team) .. " " .. describe(quotas))
        end,
        Execute = function(command)
            env:record("Execute " .. command)
            return 0
        end,
        IsIoiLoaded = function()
            return env.ioiLoaded
        end,
        SetBotProgressionLimits = function(...)
            env:record("SetBotProgressionLimits " .. describe({ ... }))
        end,
        SetBotReinforcements = function(allow1, allow2, reset)
            env:record("SetBotReinforcements " .. tostring(allow1) .. " " .. tostring(allow2) .. " " .. tostring(reset))
        end,
        SetBotHeroesAllowed = function(allow1, allow2)
            env:record("SetBotHeroesAllowed " .. tostring(allow1) .. " " .. tostring(allow2))
        end,
        GetKitLimitations = function(_paths)
            return env.kitLimitations
        end,
        SetBotLimits = function(teamId, _kitCaps, _groupCaps)
            env:record("SetBotLimits " .. tostring(teamId))
        end,
        SetTeamFallbackKits = function(kit1, kit2)
            env:record("SetTeamFallbackKits " .. tostring(kit1) .. " " .. tostring(kit2))
        end,
        GetSettings = function(name)
            return { AimNoiseScale = 4, PlayerCount = 0, _name = name }
        end,
    }
    -- Socket factory; every connect is recorded.
    SocketManager = {
        CreateConnect = function(host, port)
            env:record("socket connect " .. tostring(host) .. ":" .. tostring(port))
            return newSocket(env)
        end,
    }
    print = function(...)
        local parts = {}
        for index = 1, select("#", ...) do
            parts[index] = tostring((select(index, ...)))
        end
        env:record("print " .. table.concat(parts, "\t"))
    end
    os.getenv = function(name)
        return env.envVars[name]
    end
    for name in pairs(package.loaded) do
        if name == "gc-config" or name == "gc-live" or string.find(name, "/", 1, true) then
            package.loaded[name] = nil
        end
    end
    package.searchers = {
        function(name)
            if name == "gc-config" or name == "gc-live" then
                if files[name] == nil then
                    return nil
                end
                return function()
                    return files[name]()
                end
            end
            local path = name
            if string.sub(path, 1, 7) ~= "common/" then
                path = "server/" .. path
            end
            if not string.find(path, ".lua", 1, true) then
                path = path .. ".lua"
            end
            local chunk = loadfile(pluginRoot .. "/" .. path)
            if chunk == nil then
                return nil
            end
            return chunk
        end,
    }
end

-- Loads the plugin entry script from pluginRoot.
function FakeKyber:loadPlugin(pluginRoot)
    local chunk, err = loadfile(pluginRoot .. "/server/__init__.lua")
    if chunk == nil then
        error(err)
    end
    chunk()
end

return FakeKyber
