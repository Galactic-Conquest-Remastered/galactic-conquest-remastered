-- State of one loaded level: config, reinforcement ledgers (purchased stock and the bot quota), bot alive limits, roster,
-- client sync, timers, and the match-end body.

local AiPolicy = require("gc/ai_policy")
local BotLimits = require("gc/bot_limits")
local BotPool = require("gc/bot_pool")
local Json = require("common/json")
local KitReader = require("gc/kit_reader")
local Ledger = require("gc/ledger")
local PlayerView = require("gc/player_view")
local ReinforcementSync = require("gc/reinforcement_sync")
local Roster = require("gc/roster")
local Scoreboard = require("gc/scoreboard")

local Match = {}
Match.__index = Match

Match.SNAPSHOT_INTERVAL = 5
Match.RESEND_INTERVAL = 30
Match.PERIODIC_INTERVAL = 2
Match.BOT_FILL_INTERVAL = 5

-- New match for one config; pendingInitialSync sends every client a full snapshot on the first tick.
function Match.new(config, delivery, unlockMask, pendingInitialSync)
    local ledger = Ledger.new(config:get("budget"))
    local botLedger = Ledger.new(BotPool.budget(config))
    local kitReader = KitReader.new()
    return setmetatable({
        config = config,
        ledger = ledger,
        botLedger = botLedger,
        botLimits = BotLimits.new(config),
        kitReader = kitReader,
        roster = Roster.new(config, kitReader),
        sync = ReinforcementSync.new(config, ledger, delivery, botLedger),
        unlockMask = unlockMask,
        duration = 0,
        nextSnapshot = Match.SNAPSHOT_INTERVAL,
        nextGcrResend = Match.RESEND_INTERVAL,
        nextSideResync = Match.PERIODIC_INTERVAL,
        nextSwapPass = Match.PERIODIC_INTERVAL,
        nextBotFill = 0,
        nextFillSummary = 0,
        pendingInitialSync = pendingInitialSync,
        reported = false,
        -- Clients set up for this match (seat, mask, limits), by PlayerView.clientKey.
        setUp = {},
        fallbackMissingLogged = { a = false, b = false },
        setAssetFailLogged = {},
    }, Match)
end

-- Adds simulated seconds from one server tick.
function Match:advance(dt)
    if type(dt) == "number" and dt > 0 then
        self.duration = self.duration + dt
    end
end

-- Moves dead humans on side off an exhausted item's kits onto the side's fallback kit.
function Match:swapExhaustedKit(side, itemId)
    local fallback = self.config:fallbackKit(side)
    if fallback == nil then
        if not self.fallbackMissingLogged[side] then
            self.fallbackMissingLogged[side] = true
            print("gc-conquest: no fallbackKit for side " .. side)
        end
        return
    end
    local assets = {}
    for _, name in ipairs(self.config:assetNamesForItem(itemId, side)) do
        assets[name] = true
    end
    if next(assets) == nil then
        return
    end
    for _, player in ipairs(PlayerView.humans()) do
        if self.config:sideForTeam(PlayerView.team(player, nil)) == side and not PlayerView.isAlive(player) then
            local kit = self.kitReader:read(player)
            if type(kit) == "string" and assets[kit] then
                local okSet, err = pcall(function()
                    player:SetCustomizationAsset(fallback)
                end)
                if not okSet then
                    local key = side .. ":" .. tostring(err)
                    if not self.setAssetFailLogged[key] then
                        self.setAssetFailLogged[key] = true
                        print("gc-conquest: SetCustomizationAsset failed for side " .. side)
                    end
                end
            end
        end
    end
end

-- Re-runs the fallback swap for every item already at zero.
function Match:swapAllExhaustedKits()
    self.ledger:eachExhausted(function(side, itemId)
        pcall(self.swapExhaustedKit, self, side, itemId)
    end)
end

-- The ledger a spawn on side spends from: bots on a side with players use the bot quota, everyone else the purchased stock.
function Match:spendingLedger(side, isBot)
    if isBot and BotPool.covers(self.config, side) then
        return self.botLedger
    end
    return self.ledger
end

-- Counts a limited kit spawn (humans and bots) in its ledger, then pushes the new count to the AI hook and to the
-- side's clients (a bot pool spawn updates the bot count their cards show).
function Match:countSpawn(player)
    self.roster:remember(player, nil)
    local row = self.roster:snapshot(player)
    if row == nil then
        return
    end
    if row.isBot and AiPolicy.isIoiLoaded() then
        self.unlockMask:apply(self.config, player)
    end
    if not row.isBot then
        self.unlockMask:apply(self.config, player)
        if os.getenv("GC_UNLOCK_PROBE") == "1" then
            pcall(function()
                player:DumpAbilities()
            end)
        end
    end
    local side = self.config:sideForTeam(row.team)
    local itemId = self.config:matchUnit(row.kit, side)
    local category = self.config:unitCategory(itemId, side)
    local limitsTeam = self.botLimits:onSpawn(player, row.team, itemId, category, row.isBot)
    local heroCap = (self.botHeroCaps or {})[row.team]
    if row.isBot and category == "heroes" and heroCap ~= nil and self.botLimits:alive(row.team, nil, true, "heroes") > heroCap then
        -- The bot hero caps let a second one through (the battle tests fail on this line).
        print("gc-conquest: bot hero over cap team=" .. tostring(row.team) .. " item=" .. tostring(itemId))
    end
    local left = nil
    local ledger = nil
    if side ~= nil and itemId ~= nil then
        ledger = self:spendingLedger(side, row.isBot)
        left = ledger:consume(side, itemId)
    end
    if limitsTeam ~= nil then
        AiPolicy.pushBotLimits(self, limitsTeam, false)
        AiPolicy.pushKitQuotas(self, limitsTeam, false)
    end
    if left == nil then
        -- A limited kit spawned with nothing left in its ledger: the limit leaked (the battle tests fail on this line).
        if ledger ~= nil and ledger:left(side, itemId) ~= nil then
            print("gc-conquest: kit spawn over quota " .. tostring(itemId) .. " side=" .. tostring(side) .. " bot=" .. tostring(row.isBot == true))
        end
        return
    end
    if row.isBot then
        local pool = ledger == self.botLedger and " pool=bots" or ""
        print("gc-conquest: bot spawn consumed " .. tostring(itemId) .. " side=" .. tostring(side) .. " left=" .. tostring(left) .. pool)
    end
    AiPolicy.pushKitQuotas(self, row.team, false)
    self.sync:broadcastSide(side, { [itemId] = true })
    if ledger == self.botLedger then
        return
    end
    if left <= 0 then
        self:swapExhaustedKit(side, itemId)
    end
end

-- Records a death of a limited kit so it is debited after the match, from team stock or from the bot quota.
function Match:countKitDeath(victim)
    local limitsTeam = self.botLimits:onGone(victim)
    if limitsTeam ~= nil then
        AiPolicy.pushBotLimits(self, limitsTeam, false)
        AiPolicy.pushKitQuotas(self, limitsTeam, false)
    end
    local row = self.roster:snapshot(victim)
    if row == nil then
        return
    end
    local side = self.config:sideForTeam(row.team)
    local itemId = self.config:matchUnit(row.kit, side)
    if side == nil or itemId == nil then
        return
    end
    local ledger = self:spendingLedger(side, row.isBot)
    if ledger:recordDeath(side, itemId) then
        local pool = ledger == self.botLedger and " pool=bots" or ""
        print("gc-conquest: kit death " .. tostring(itemId) .. " side=" .. tostring(side) .. " bot=" .. tostring(row.isBot == true) .. pool)
    end
end

-- Refreshes every player's roster row and re-applies unlock masks after team changes.
function Match:rememberAll()
    local list = PlayerView.all()
    if list == nil then
        return
    end
    for _, player in ipairs(list) do
        self.roster:remember(player, nil)
        self.unlockMask:applyOnTeamChange(self.config, player, self.roster:snapshot(player), AiPolicy.isIoiLoaded)
    end
end

-- How spawn limits are enforced, for the match-end body.
function Match:enforcement()
    if not self.config:hasVerifiedAssets() then
        return "no-verified-assets"
    end
    if not self.ledger:hasBudget() then
        return "no-budget"
    end
    return "client-enforced"
end

-- Builds the match-end event body from a final roster pass; `declared` is the mode's own winner (1, 2, 0 draw, nil).
function Match:endBody(levelName, modeName, declared)
    self:rememberAll()
    local score, kills = Scoreboard.teamTotals(self.roster.rows)
    local winner, loser, tie, winnerSource = Scoreboard.result(declared, score, kills)
    local remaining, used = self.ledger:report()
    local _, botUsed = self.botLedger:report()
    return {
        kind = "match-end",
        matchKey = self.config:get("matchKey"),
        map = levelName,
        mode = modeName,
        stage = self.config:stage(),
        durationSeconds = self.duration,
        winnerTeam = winner,
        loserTeam = loser,
        tie = tie,
        winnerSource = winnerSource,
        teamScore = score,
        teamKills = kills,
        reinforcementsRemaining = remaining,
        reinforcementsUsed = used,
        botReinforcementsUsed = botUsed,
        seenKits = Json.array(self.roster:seenKits()),
        enforcement = self:enforcement(),
        players = Json.array(Scoreboard.rankedHumans(self.roster.rows)),
    }
end

return Match
