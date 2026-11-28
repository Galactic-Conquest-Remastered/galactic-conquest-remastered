-- Applies a side's revoked unlock bits to a player through SetRevokedUnlocks, re-applying when their team changes.

local PlayerView = require("gc/player_view")

local UnlockMask = {}
UnlockMask.__index = UnlockMask

-- New mask applier; the team each player last got a mask for is remembered for the whole process.
function UnlockMask.new()
    return setmetatable({ appliedTeam = {} }, UnlockMask)
end

-- Side for a player from their Kyber team, else from the roster by persona name.
local function unlockSide(config, player)
    local okTeam, team = pcall(function()
        return player.team
    end)
    local side = okTeam and config:sideForTeam(team) or nil
    if side ~= nil or type(config:get("players")) ~= "table" then
        return side
    end
    local okName, name = pcall(function()
        return player.name
    end)
    if not okName then
        return nil
    end
    return config:rosterSideForName(name)
end

-- Revokes the side's unlock bits (the "any" list before the side is known) and logs the result.
function UnlockMask:apply(config, player)
    if not config:hasRevokedUnlocks() then
        return
    end
    local side = unlockSide(config, player)
    local revoked = config:revokedUnlocksFor(side)
    if revoked == nil then
        return
    end
    local ok, err = pcall(function()
        player:SetRevokedUnlocks(revoked)
    end)
    print("GC_UNLOCK_MASK side=" .. tostring(side) .. " revoked=" .. tostring(#revoked) .. " ok=" .. tostring(ok) .. (ok and "" or (" err=" .. tostring(err))))
end

-- Applies the mask when a snapshot row shows the player on a new non-zero team; bots only when botsIncluded().
function UnlockMask:applyOnTeamChange(config, player, row, botsIncluded)
    if row == nil or (row.isBot and not botsIncluded()) or row.team == nil or row.team == 0 then
        return
    end
    local key = PlayerView.trackKey(player)
    if self.appliedTeam[key] ~= row.team then
        self.appliedTeam[key] = row.team
        self:apply(config, player)
    end
end

return UnlockMask
