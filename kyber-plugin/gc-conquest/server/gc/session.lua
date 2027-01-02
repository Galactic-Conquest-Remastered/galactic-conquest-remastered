-- Process-lifetime plugin state: the active match, config reloads, the chat link, and one handler per Kyber server event.

local AiPolicy = require("gc/ai_policy")
local BotAim = require("gc/bot_aim")
local ChatRelay = require("gc/chat_relay")
local Delivery = require("gc/delivery")
local Http = require("common/http")
local Json = require("common/json")
local Link = require("common/link")
local Lobby = require("gc/lobby")
local LobbyControl = require("gc/lobby_control")
local Match = require("gc/match")
local MatchConfig = require("gc/match_config")
local PlayerView = require("gc/player_view")
local Preround = require("gc/preround")
local ScoreLimit = require("gc/score_limit")
local UnlockMask = require("gc/unlock_mask")

local Session = {}
Session.__index = Session

Session.BOT_DEBUG_AFTER = 20
Session.BOT_DEBUG_EVERY = 10

-- New session idling on an empty config until a gc-config.lua loads.
function Session.new()
    local session = setmetatable({
        active = false,
        levelName = nil,
        modeName = nil,
        pipeKitLogged = false,
        delivery = Delivery.new(),
        unlockMask = UnlockMask.new(),
        lobby = LobbyControl.new(),
        botAim = BotAim.new(),
    }, Session)
    session.match = Match.new(MatchConfig.empty(), session.delivery, session.unlockMask, false)
    session.link = nil
    session.chat = ChatRelay.new(nil)
    return session
end

-- Zeroes the GC_FORCE_ZERO item on both sides (dev disable test).
local function applyForceZero(match)
    local itemId = os.getenv("GC_FORCE_ZERO")
    if type(itemId) ~= "string" or itemId == "" then
        return
    end
    for _, side in ipairs(match.ledger:forceZero(itemId)) do
        print("gc-conquest: GC_FORCE_ZERO " .. itemId .. " side=" .. side)
    end
end

-- Starts a fresh match from a loaded gc-config table and points the event transport at its ingest.
function Session:applyConfig(fresh)
    if type(fresh) ~= "table" then
        return false
    end
    local config = MatchConfig.new(fresh)
    if config.skippedPipeKits > 0 and not self.pipeKitLogged then
        self.pipeKitLogged = true
        print("gc-conquest: skipping kit name containing '|'")
    end
    self.unlockMask.appliedTeam = {}
    self.match = Match.new(config, self.delivery, self.unlockMask, true)
    self.active = true
    applyForceZero(self.match)
    local port, secret = config:get("ingestPort"), config:get("secret")
    if type(port) == "number" and type(secret) == "string" and secret ~= "" then
        pcall(Http.configure, port, secret)
    else
        pcall(Http.reset)
        print("gc-conquest: ingestPort or secret missing; events stay local")
    end
    self:openLink(config)
    return true
end

-- Replaces the chat link with the one the config names: dial the master, or (dedicated only) listen for it.
-- Match events the old link had not sent yet move to the new one.
function Session:openLink(config)
    self:closeLink()
    local spec, matchKey, secret = config:get("link"), config:get("matchKey"), config:get("secret")
    local usable = type(spec) == "table" and type(spec.port) == "number" and type(matchKey) == "string" and type(secret) == "string" and secret ~= ""
    if usable and spec.mode == "dial" then
        self.link = Link.dial(spec.port, matchKey, secret)
    elseif usable and spec.mode == "listen" then
        self.link = Link.listen(spec.port, matchKey, secret)
    end
    if self.link ~= nil then
        for _, line in ipairs(self.heldEvents or {}) do
            self.link:sendLine(line)
        end
        self.heldEvents = {}
    end
    self.chat = ChatRelay.new(self.link)
end

-- Closes the chat link, if any, keeping its unsent match events for the next link.
function Session:closeLink()
    if self.link ~= nil then
        self.heldEvents = self.heldEvents or {}
        for _, line in ipairs(self.link:unsentEvents()) do
            self.heldEvents[#self.heldEvents + 1] = line
        end
        self.link:close()
    end
    self.link = nil
    self.chat = ChatRelay.new(nil)
end

-- Moves the link: sends what is queued and takes roster updates.
function Session:pumpLink(dt)
    if self.link ~= nil then
        local messages = self.link:pump(dt)
        self:takeRoster(messages)
    end
end

-- Applies the newest roster update among `messages` and re-seats humans on the next tick.
function Session:takeRoster(messages)
    for _, message in ipairs(messages) do
        if message.t == "roster" and self.match.config:setPlayers(message.players) then
            self.lobby.lastSeat = nil
        end
    end
end

-- Loads server/gc-config.lua at plugin start.
function Session:loadInitialConfig()
    local loaded, initial = pcall(require, "gc-config")
    if loaded and type(initial) == "table" then
        self:applyConfig(initial)
    else
        print("gc-conquest: no server/gc-config.lua; idle until Level:Loaded reload")
    end
end

-- Re-reads gc-config.lua for a new level; a failed read keeps the current match untouched.
function Session:reloadConfig()
    package.loaded["gc-config"] = nil
    local ok, fresh = pcall(require, "gc-config")
    if not ok or type(fresh) ~= "table" then
        print("gc-conquest: gc-config reload failed; keeping previous config")
        return false
    end
    return self:applyConfig(fresh)
end

-- Sends one match event over HTTP and, on a dedicated server, over the link.
function Session:sendEvent(body)
    Http.enqueue(Json.encode(body))
    Http.pump(200)
    if self.link ~= nil and self.link.mode == "listen" then
        body.t = "event"
        self.link:send(body)
        self:pumpLink(0)
    end
end

-- Reports a match that ended without Level:Complete (the host left for the menu, the map changed, a crash), so the
-- campaign can offer the battle again.
function Session:reportAbort(reason)
    local match = self.match
    if not self.active or match.reported or not match.onLevel then
        return
    end
    match.reported = true
    self:sendEvent({
        kind = "match-abort",
        matchKey = match.config:get("matchKey"),
        map = self.levelName,
        mode = self.modeName,
        reason = reason,
        durationSeconds = match.duration,
    })
end

-- Queues the match-end event once per match and starts sending it; `declared` is the mode's own winner, if any.
function Session:reportMatchEnd(declared)
    local match = self.match
    if match.reported then
        return
    end
    match.reported = true
    local body = match:endBody(self.levelName, self.modeName, declared)
    print("gc-conquest: match end used=" .. Json.encode({ stock = body.reinforcementsUsed, bots = body.botReinforcementsUsed }))
    Http.enqueue(Json.encode(body))
    Http.pump(200)
    if self.link ~= nil and self.link.mode == "listen" then
        body.t = "event"
        self.link:send(body)
        self:pumpLink(0)
    end
end

-- Server:Init: applies the preround player threshold before PF_GameMode_Controller entities spawn.
function Session:onServerInit()
    self.lobby:applyLobbyThreshold(self.match.config)
end

-- Level:Loaded: FrontEnd idles the plugin; any other level reloads the config and sets up the lobby.
function Session:onLevelLoaded(level, mode)
    local frontEnd = type(level) == "string" and string.find(string.lower(level), "frontend", 1, true) ~= nil
    self:reportAbort(frontEnd and "frontend" or "level-change")
    if frontEnd then
        self.levelName = level
        self.modeName = ""
        self.active = false
        self:closeLink()
        return
    end
    if type(level) == "string" then
        self.levelName = level
    end
    self.modeName = type(mode) == "string" and mode or ""
    if not self:reloadConfig() then
        self.active = false
        self.heldEvents = {}
        self:closeLink()
        self.match = Match.new(MatchConfig.empty(), self.delivery, self.unlockMask, false)
        self.lobby:suppressIdle()
        return
    end
    local match = self.match
    match.onLevel = true
    self.lobby:applyLobbyThreshold(match.config)
    AiPolicy.push(match, self.active, true)
    self.lobby:forceWindowed()
    self.lobby:forceTeam()
    if Lobby.isHolding(match.config) then
        self.lobby:hold(match)
    else
        self.lobby:fillBots(match)
        self.lobby:logFillSummary(match)
    end
    -- Players who stayed connected through the host's level change get no ServerPlayer:Joined: set them up now.
    for _, player in ipairs(PlayerView.humans()) do
        self:setUpPlayer(player)
    end
end

-- Server:UpdatePre: advances time and runs the periodic sync, AI, lobby, snapshot, and transport work.
function Session:onTick(dt)
    Http.advance(dt)
    if not self.active then
        Http.pump(4)
        self:pumpLink(dt)
        return
    end
    local match = self.match
    match:advance(dt)
    self.botAim:track(match.config)
    self:pumpLink(dt)
    if match.pendingInitialSync then
        match.pendingInitialSync = false
        match.sync:broadcastAll()
        AiPolicy.push(match, self.active, true)
    end
    if match.duration >= match.nextGcrResend then
        match.sync:broadcastAll()
        match.nextGcrResend = match.nextGcrResend + Match.RESEND_INTERVAL
    end
    if match.duration >= match.nextSideResync then
        match.sync:resyncSides()
        AiPolicy.push(match, self.active, false)
        match.nextSideResync = match.nextSideResync + Match.PERIODIC_INTERVAL
    end
    self.lobby:forceTeam()
    self.lobby:seatTeamsOnce(match)
    if Lobby.isHolding(match.config) then
        self.lobby:hold(match)
        Http.pump(4)
        return
    end
    if match.duration >= match.nextSwapPass then
        match:swapAllExhaustedKits()
        self.lobby:grantBattlepoints()
        if match.duration >= match.nextBotFill then
            self.lobby:fillBots(match)
            self.lobby:logFillSummary(match)
            match.nextBotFill = match.duration + Match.BOT_FILL_INTERVAL
        end
        if match.duration >= Session.BOT_DEBUG_AFTER and math.floor(match.duration) % Session.BOT_DEBUG_EVERY < Match.PERIODIC_INTERVAL then
            self.lobby:debugBots()
        end
        match.nextSwapPass = match.nextSwapPass + Match.PERIODIC_INTERVAL
    end
    if match.duration >= match.nextSnapshot then
        match:rememberAll()
        match.nextSnapshot = match.nextSnapshot + Match.SNAPSHOT_INTERVAL
    end
    Http.pump(4)
end

-- ServerPlayer:Joined: sets the player up for the match.
function Session:onJoined(player)
    self:setUpPlayer(player)
end

-- Seats a human on their side's team, masks unlocks, records them, and sends their limits snapshot, which Kyber.dll
-- holds until their client's event stream is up, so it lands before their first deploy. Once per client per match.
function Session:setUpPlayer(player)
    if not self.active then
        return
    end
    local match = self.match
    local key = PlayerView.clientKey(player)
    if match.setUp[key] then
        return
    end
    match.setUp[key] = true
    LobbyControl.seatOnSide(match.config, player)
    self.unlockMask:apply(match.config, player)
    match.roster:remember(player, nil)
    match.sync:sendFull(player)
    AiPolicy.push(match, self.active, false)
end

-- ServerPlayer:SendMessage: relays a human's all or team line to the campaign.
function Session:onChat(player, message, channel)
    if self.active then
        self.chat:heard(player, message, channel)
    end
end

-- ServerPlayer:Disconnect: records the final stats and forgets the player's last sent side.
function Session:onDisconnect(player)
    if not self.active then
        return
    end
    local match = self.match
    match.setUp[PlayerView.clientKey(player)] = nil
    match.roster:remember(player, nil)
    local limitsTeam = match.botLimits:onGone(player)
    if limitsTeam ~= nil then
        AiPolicy.pushBotLimits(match, limitsTeam, false)
        AiPolicy.pushKitQuotas(match, limitsTeam, false)
    end
    match.sync:forget(player)
    AiPolicy.push(match, self.active, false)
end

-- ServerPlayer:Spawned: logs the kit for id discovery, refreshes a human's star levels and unlocks, and counts the spawn.
function Session:onSpawned(player)
    local match = self.match
    local okName, who = pcall(function()
        return player.name
    end)
    print("GC_KIT team=" .. tostring(player.team) .. " player=" .. tostring(okName and who or "?") .. " kit=" .. tostring(match.kitReader:read(player))
        .. " bp=" .. tostring(PlayerView.number(player, "battlepoints", 0)))
    if not self.active then
        return
    end
    if not PlayerView.isBot(player) then
        match.sync:sendStarLevels(player)
        match.sync:sendRevokedUnlocks(player)
    end
    match:countSpawn(player)
end

-- ServerPlayer:Killed: records the victim's kit death and both players' stats.
function Session:onKilled(victim, inflictor, weapon)
    if not self.active then
        return
    end
    local match = self.match
    local weaponName = nil
    if type(weapon) == "string" then
        weaponName = weapon
    end
    if os.getenv("GC_DEV") == "1" then
        print("GC_DEATH team=" .. tostring(PlayerView.team(victim, 0)) .. " player=" .. tostring(PlayerView.string(victim, "name")))
    end
    match:countKitDeath(victim)
    match.roster:remember(victim, nil)
    match.roster:remember(inflictor, weaponName)
end

-- Level:Complete: sends the match-end event with the mode's declared winner (1, 2, 0 for a draw, nil when none).
function Session:onLevelComplete(declared)
    if not self.active then
        return
    end
    self:reportMatchEnd(declared)
end

-- Registers every handler with Kyber's EventManager.
function Session:listen()
    EventManager.Listen("Server:Init", function()
        self:onServerInit()
    end)
    EventManager.Listen("Level:Loaded", function(level, mode)
        self:onLevelLoaded(level, mode)
    end)
    EventManager.Listen("Server:UpdatePre", function(dt)
        self:onTick(dt)
    end)
    EventManager.Listen("ServerPlayer:Joined", function(player)
        self:onJoined(player)
    end)
    EventManager.Listen("ServerPlayer:Disconnect", function(player)
        self:onDisconnect(player)
    end)
    EventManager.Listen("ServerPlayer:Spawned", function(player)
        self:onSpawned(player)
    end)
    EventManager.Listen("ServerPlayer:Killed", function(victim, inflictor, weapon)
        self:onKilled(victim, inflictor, weapon)
    end)
    EventManager.Listen("ServerPlayer:SendMessage", function(player, message, channel)
        self:onChat(player, message, channel)
    end)
    EventManager.Listen("Level:Complete", function(declared)
        self:onLevelComplete(declared)
    end)
    ScoreLimit.install(EventManager)
    Preround.install(EventManager, function()
        return self.match.config
    end, function()
        self.lobby:applyLobbyThreshold(self.match.config)
    end)
end

return Session
