-- Drives the engine lobby through console settings: bot fill, the pre-match hold, and the dev knobs.

local Lobby = require("gc/lobby")
local PlayerView = require("gc/player_view")

local LobbyControl = {}
LobbyControl.__index = LobbyControl

-- Dev cheat: human players are topped back up to this many battlepoints so any kit can be spawned.
LobbyControl.BATTLEPOINTS_CHEAT = 100000
LobbyControl.FILL_SUMMARY_INTERVAL = 30
LobbyControl.BOT_DEBUG_LINES = 8

local BOT_DEBUG_KEYS = {
    "AimNoiseScale",
    "AimNoiseScaleTeam1",
    "AimNoiseScaleTeam2",
    "KitChangeProbability",
    "SpecialSpawnProbability",
    "SpecialSpawnProbability_Gameplay",
    "HeroSpawnProbability",
    "HeroSpawnProbability_Gameplay",
    "ForceFillGameplayBotsTeam1",
    "ForceFillGameplayBotsTeam2",
    "ForceApplyGameplayBotsCount",
    "AllowAddAutoFillPlayers",
    "AllowRemoveAutoFillPlayers",
    "ClientEnabled",
    "ForceServerControl",
    "PlayerCount",
    "ForcedServerAutoPlayerCount",
    "AllowRespawn",
}

-- Runs one console command; errors from the engine are ignored.
local function execute(command)
    pcall(Console.Execute, command)
end

-- New controller; its log throttles and debug budget live for the whole process.
function LobbyControl.new()
    return setmetatable({
        lastForceTeam = -1,
        lastSeat = -1,
        lastHoldLog = -1,
        lastSuppress = -1,
        botDebugLeft = LobbyControl.BOT_DEBUG_LINES,
    }, LobbyControl)
end

-- Logs "holding for players have/need" at most once per simulated second.
function LobbyControl:logHold(match)
    local need = Lobby.holdForPlayers(match.config)
    if need <= 0 then
        return
    end
    local have = Lobby.countHumans()
    local stamp = math.floor(match.duration)
    if stamp == self.lastHoldLog then
        return
    end
    self.lastHoldLog = stamp
    print("gc-conquest: holding for players " .. have .. "/" .. need)
end

-- Turns autofill off so the lobby stays empty while holding.
local function suppressBots()
    execute("AutoPlayers.AllowAddAutoFillPlayers 0")
    execute("AutoPlayers.AllowRemoveAutoFillPlayers 1")
    execute("AutoPlayers.ForceApplyGameplayBotsCount 0")
    execute("AutoPlayers.ForceFillGameplayBotsTeam1 0")
    execute("AutoPlayers.ForceFillGameplayBotsTeam2 0")
end

-- Toggles the spawn-timer and bot-respawn settings cleared during a pre-match hold.
local function setAutoSpawn(enabled)
    local flag = enabled and "1" or "0"
    execute("Gameplay.AutoSpawn " .. flag)
    execute("Player.AutoSpawn " .. flag)
    execute("Game.AutoSpawn " .. flag)
    execute("VeniceOnline.AutoSpawn " .. flag)
    execute("AutoPlayers.AllowRespawn " .. flag)
end

-- Clears bots and auto-spawn once while the server holds idle between battles.
function LobbyControl:suppressIdle()
    suppressBots()
    setAutoSpawn(false)
end

-- Sets Whiteshark.LobbyThreshold so every mode starts at 2 players (or holdForPlayers if higher).
function LobbyControl:applyLobbyThreshold(config)
    local threshold = Lobby.preroundThreshold(config)
    local maxDiff = -1
    local ok, ws = pcall(function()
        return Console.GetSettings("Whiteshark")
    end)
    if ok and ws ~= nil then
        pcall(function()
            ws.LobbyThreshold = threshold
            ws.MaxTeamSizeDifference = maxDiff
        end)
    end
    execute("Whiteshark.LobbyThreshold " .. threshold)
    execute("Whiteshark.MaxTeamSizeDifference " .. maxDiff)
end

-- Suppresses bots and auto-spawn at most once per simulated second (every tick would flood the console).
function LobbyControl:suppressOnce(match)
    local stamp = math.floor(match.duration)
    if stamp == self.lastSuppress then
        return
    end
    self.lastSuppress = stamp
    suppressBots()
    setAutoSpawn(false)
end

-- Applies test-run env overrides: GC_TIMESCALE (game speed) and GC_BOT_KIT_CHANGE (AutoPlayers.KitChangeProbability, 0..1).
local function applyTestOverrides()
    local ts = tonumber(os.getenv("GC_TIMESCALE") or "")
    if ts ~= nil and ts > 0 and ts ~= 1 then
        execute("GameTime.TimeScale " .. tostring(ts))
    end
    local kitChange = tonumber(os.getenv("GC_BOT_KIT_CHANGE") or "")
    if kitChange ~= nil and kitChange >= 0 and kitChange <= 1 then
        execute("AutoPlayers.KitChangeProbability " .. tostring(kitChange))
    end
end

-- Fills each team toward its target, or keeps bots out while a hold is active. This plugin is the only bot owner.
function LobbyControl:fillBots(match)
    local config = match.config
    if Lobby.isHolding(config) then
        suppressBots()
        self:logHold(match)
        return
    end
    local _, _, human1, human2 = Lobby.countRoster()
    local capMax = Lobby.battleMaxPlayers(config)
    local configured = config:get("maxPlayers")
    if type(configured) == "number" and configured >= 2 and configured < capMax then
        capMax = math.floor(configured)
    end
    local cap1, cap2 = Lobby.teamCaps(capMax)
    local fill1, fill2 = Lobby.fillTargets(config, cap1, cap2, human1, human2)
    local allowAdd = (fill1 > 0 or fill2 > 0) and "1" or "0"
    execute("AutoPlayers.AllowAddAutoFillPlayers " .. allowAdd)
    execute("AutoPlayers.AllowRemoveAutoFillPlayers 1")
    execute("AutoPlayers.ForceApplyGameplayBotsCount 1")
    execute("AutoPlayers.ForceFillGameplayBotsTeam1 " .. fill1)
    execute("AutoPlayers.ForceFillGameplayBotsTeam2 " .. fill2)
    execute("UpdateAI 1")
    setAutoSpawn(true)
    applyTestOverrides()
end

-- Logs humans, bots, and caps once per 30 simulated seconds.
function LobbyControl:logFillSummary(match)
    if match.duration < match.nextFillSummary then
        return
    end
    match.nextFillSummary = match.duration + LobbyControl.FILL_SUMMARY_INTERVAL
    local humans, bots, h1, h2 = Lobby.countRoster()
    local maxPlayers = Lobby.battleMaxPlayers(match.config)
    local cap1, cap2 = Lobby.teamCaps(maxPlayers)
    print(
        "gc-conquest: fill humans="
            .. humans
            .. " h1="
            .. h1
            .. " h2="
            .. h2
            .. " bots="
            .. bots
            .. " cap="
            .. maxPlayers
            .. " t1="
            .. cap1
            .. " t2="
            .. cap2
            .. " fake="
            .. Lobby.fakeHumans()
    )
end

-- Hold-screen pass: suppress bots and spawning, top up battlepoints, and log the hold.
function LobbyControl:hold(match)
    self:suppressOnce(match)
    self:grantBattlepoints()
    self:logHold(match)
end

-- The GC_FORCE_TEAM dev team (1 or 2), or nil when unset.
local function forcedTeam()
    local want = tonumber(os.getenv("GC_FORCE_TEAM") or "")
    if want == 1 or want == 2 then
        return want
    end
    return nil
end

-- GC_SPLIT_HUMANS=1 (the battle rig, whose two PCs are one EA account): the first human plays side a, the rest b.
local function splitSide(index)
    if os.getenv("GC_SPLIT_HUMANS") ~= "1" then
        return nil
    end
    return index == 1 and "a" or "b"
end

-- Moves a human onto the Kyber team of `side`, or of the side the roster has them on; GC_FORCE_TEAM overrides it.
function LobbyControl.seatOnSide(config, player, side)
    if forcedTeam() ~= nil or PlayerView.isBot(player) then
        return
    end
    local name = PlayerView.string(player, "name")
    side = side or config:rosterSide(name, PlayerView.kyberUserId(player))
    local team = config:teamForSide(side)
    if team == nil or PlayerView.team(player, 0) == team then
        return
    end
    local ok = pcall(function()
        player:SetTeam(team)
    end)
    print("gc-conquest: seat " .. tostring(name) .. " side=" .. side .. " team=" .. team .. " ok=" .. tostring(ok))
end

-- Longest wait, in simulated seconds, between two seating tries for a human the engine keeps moving back.
LobbyControl.SEAT_RETRY_MAX = 30

-- Seats every human on their side's team, checking at most once per simulated second (the engine may move a joiner).
-- A human the engine keeps moving back is retried with a doubling wait instead of every second.
function LobbyControl:seatTeamsOnce(match)
    local stamp = math.floor(match.duration)
    if stamp == self.lastSeat then
        return
    end
    self.lastSeat = stamp
    self.seatRetry = self.seatRetry or {}
    for index, player in ipairs(PlayerView.humans()) do
        local key = PlayerView.clientKey(player)
        local side = splitSide(index)
            or match.config:rosterSide(PlayerView.string(player, "name"), PlayerView.kyberUserId(player))
        local team = match.config:teamForSide(side)
        if team == nil or PlayerView.team(player, 0) == team then
            self.seatRetry[key] = nil
        else
            local retry = self.seatRetry[key] or { tries = 0, at = 0 }
            if match.duration >= retry.at then
                LobbyControl.seatOnSide(match.config, player, side)
                retry.tries = retry.tries + 1
                retry.at = match.duration + math.min(LobbyControl.SEAT_RETRY_MAX, 2 ^ (retry.tries - 1))
                self.seatRetry[key] = retry
            end
        end
    end
end

-- Moves each human onto GC_FORCE_TEAM (1 or 2) so a held spawn screen shows that side's cards.
function LobbyControl:forceTeam()
    local want = forcedTeam()
    if want == nil then
        return
    end
    local list = PlayerView.all()
    if list == nil then
        return
    end
    for _, player in ipairs(list) do
        if not PlayerView.isBot(player) then
            if PlayerView.team(player, 0) ~= want then
                pcall(function()
                    player:SetTeam(want)
                end)
                print("gc-conquest: SetTeam " .. tostring(player.name) .. " -> " .. want)
            end
        end
    end
    if self.lastForceTeam ~= want then
        self.lastForceTeam = want
        print("gc-conquest: GC_FORCE_TEAM=" .. want)
    end
end

-- True when the GC_DEV env var asks for the dev-only knobs (battlepoint cheat, forced windowed mode).
local function devKnobs()
    return os.getenv("GC_DEV") == "1"
end

-- Drops exclusive fullscreen so the spawn screen stays visible to desktop automation (dev runs only).
function LobbyControl:forceWindowed()
    if not devKnobs() then
        return
    end
    execute("Render.FullscreenEnable 0")
    execute("RenderDevice.FullscreenEnable 0")
    execute("Window.FullscreenEnable 0")
end

-- Multiplies what each bot earned since the last pass by GC_BOT_BP_RATE (dev runs only), so bots reach reinforcement
-- prices sooner; a drop (a spend or a new round) only resets the bot's mark.
function LobbyControl:scaleBotEarnings()
    local rate = tonumber(os.getenv("GC_BOT_BP_RATE") or "")
    if rate == nil or rate <= 1 then
        return
    end
    self.botBpSeen = self.botBpSeen or {}
    for _, player in ipairs(PlayerView.all() or {}) do
        if PlayerView.isBot(player) then
            local key = PlayerView.trackKey(player)
            local points = PlayerView.number(player, "battlepoints", 0)
            local seen = self.botBpSeen[key]
            if seen ~= nil and points > seen then
                local scaled = math.floor(seen + (points - seen) * rate)
                pcall(function()
                    player:SetBattlepoints(scaled)
                end)
                points = scaled
            end
            self.botBpSeen[key] = points
        end
    end
end

-- Keeps every human at the battlepoint cheat level, every bot at GC_BOT_BP when that is set, and scales bot earnings
-- by GC_BOT_BP_RATE (dev runs only).
function LobbyControl:grantBattlepoints()
    if not devKnobs() then
        return
    end
    self:scaleBotEarnings()
    local botBp = tonumber(os.getenv("GC_BOT_BP") or "")
    if botBp ~= nil and botBp > 0 then
        for _, player in ipairs(PlayerView.all() or {}) do
            if PlayerView.isBot(player) and PlayerView.number(player, "battlepoints", 0) < botBp then
                pcall(function()
                    player:SetBattlepoints(math.floor(botBp))
                end)
            end
        end
    end
    for _, player in ipairs(PlayerView.humans()) do
        if PlayerView.number(player, "battlepoints", 0) < LobbyControl.BATTLEPOINTS_CHEAT - 5000 then
            pcall(function()
                player:SetBattlepoints(LobbyControl.BATTLEPOINTS_CHEAT)
            end)
        end
    end
end

-- Prints AutoPlayers settings and player counts, a limited number of times per process.
function LobbyControl:debugBots()
    if self.botDebugLeft <= 0 then
        return
    end
    self.botDebugLeft = self.botDebugLeft - 1
    local parts = {}
    local okS, settings = pcall(function()
        return Console.GetSettings("AutoPlayers")
    end)
    if okS and settings ~= nil then
        for _, key in ipairs(BOT_DEBUG_KEYS) do
            local okV, value = pcall(function()
                return settings[key]
            end)
            parts[#parts + 1] = key .. "=" .. tostring(okV and value or "?")
        end
    else
        parts[1] = "settings unavailable"
    end
    local total, bots = 0, 0
    local okP, list = pcall(PlayerManager.GetPlayers)
    if okP and type(list) == "table" then
        for _, player in ipairs(list) do
            total = total + 1
            if PlayerView.isBot(player) then
                bots = bots + 1
            end
        end
    end
    print("gc-conquest: BOTDEBUG players=" .. total .. " bots=" .. bots .. " " .. table.concat(parts, " "))
end

return LobbyControl
