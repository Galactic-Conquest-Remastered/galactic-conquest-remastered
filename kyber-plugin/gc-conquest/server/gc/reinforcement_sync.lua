-- Keeps every human client's reinforcement counts, star levels, and revoked unlocks in step for one match.

local PlayerView = require("gc/player_view")
local Wire = require("gc/wire")

local ReinforcementSync = {}
ReinforcementSync.__index = ReinforcementSync

-- New sync for one match's config, ledger, and bot pool ledger, sending through delivery.
function ReinforcementSync.new(config, ledger, delivery, botLedger)
    local sync = setmetatable({
        config = config,
        ledger = ledger,
        botLedger = botLedger,
        delivery = delivery,
        lastSentSide = {},
        tooLongLogged = false,
    }, ReinforcementSync)
    sync.onTooLong = function()
        if not sync.tooLongLogged then
            sync.tooLongLogged = true
            print("gc-conquest: skipping GCR entry over line limit")
        end
    end
    return sync
end

-- GCR1 lines for one side (players' counts, and the bot pool's where players see it), optionally limited to some item ids.
function ReinforcementSync:sideLines(side, itemIdFilter)
    local entries = Wire.sideEntries(self.config, self.ledger, side, itemIdFilter, self.onTooLong, self.botLedger)
    return Wire.gcrLines(entries, self.onTooLong)
end

-- Sets this process's star card levels (server hook, and the host's own client on a listen server).
function ReinforcementSync:pushStarLevelsLocal()
    local team1, team2 = self.config:starLevelsByTeam()
    if team1 == nil then
        return
    end
    pcall(function()
        Console.SetStarCardLevels(team1, team2)
    end)
end

-- Sends the GCS1 star card level line to one player's client.
function ReinforcementSync:sendStarLevels(player)
    local team1, team2 = self.config:starLevelsByTeam()
    if team1 == nil then
        return
    end
    self.delivery:data(player, Wire.starLine(team1, team2))
end

-- Sends a player's revoked unlock bits for their side as GCU1 lines.
function ReinforcementSync:sendRevokedUnlocks(player)
    if not self.config:hasRevokedUnlocks() then
        return
    end
    local side = self.config:sideForTeam(PlayerView.team(player, nil))
    for _, line in ipairs(self.delivery:nextUnlockLines(self.config:revokedUnlocksFor(side) or {})) do
        self.delivery:data(player, line)
    end
end

-- Pushes each team's revoked unlock bits locally, tagged by team, so the listen host's own client applies its team's set.
function ReinforcementSync:pushRevokedUnlocksLocal()
    if not self.config:hasRevokedUnlocks() then
        return
    end
    for team = 1, 2 do
        local side = self.config:sideForTeam(team)
        self.delivery:pushLocal(self.delivery:nextUnlockLines(self.config:revokedUnlocksFor(side) or {}, team), false)
    end
end

-- Sends a human player their side's star levels, revoked unlocks, and full GCR1 snapshot. Sends nothing while the
-- player has no side yet (a joiner the engine has not put on a team); resyncSides sends it once the side is known.
function ReinforcementSync:sendFull(player)
    if player == nil or PlayerView.isBot(player) then
        return
    end
    local side = self.config:sideForTeam(PlayerView.team(player, nil))
    if side == nil then
        return
    end
    self:sendStarLevels(player)
    self:sendRevokedUnlocks(player)
    self.lastSentSide[PlayerView.clientKey(player)] = side
    local lines = self:sideLines(side, nil)
    if lines[1] == nil then
        return
    end
    self.delivery:sendGcr(player, lines)
end

-- Sends changed GCR1 entries to every human on one side and to the local store.
function ReinforcementSync:broadcastSide(side, itemIdFilter)
    local lines = self:sideLines(side, itemIdFilter)
    if lines[1] == nil then
        return
    end
    self.delivery:pushLocal(lines, false)
    for _, player in ipairs(PlayerView.humans()) do
        if self.config:sideForTeam(PlayerView.team(player, nil)) == side then
            self.delivery:sendGcr(player, lines)
            self.lastSentSide[PlayerView.clientKey(player)] = side
        end
    end
end

-- Full resend: local star levels, both teams' unlocks and both sides' counts locally, then every player.
function ReinforcementSync:broadcastAll()
    self:pushStarLevelsLocal()
    self:pushRevokedUnlocksLocal()
    self.delivery:pushLocal(self:sideLines("a", nil), true)
    self.delivery:pushLocal(self:sideLines("b", nil), true)
    for _, player in ipairs(PlayerView.all() or {}) do
        self:sendFull(player)
    end
end

-- Sends a full snapshot to each human whose side changed since the last send.
function ReinforcementSync:resyncSides()
    for _, player in ipairs(PlayerView.humans()) do
        local side = self.config:sideForTeam(PlayerView.team(player, nil))
        if side ~= nil and self.lastSentSide[PlayerView.clientKey(player)] ~= side then
            self:sendFull(player)
        end
    end
end

-- Forgets the last side sent to a player (on disconnect).
function ReinforcementSync:forget(player)
    self.lastSentSide[PlayerView.clientKey(player)] = nil
end

return ReinforcementSync
