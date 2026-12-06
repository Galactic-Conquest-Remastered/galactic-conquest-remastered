-- Guarded reads of Kyber ServerPlayer fields; any field read may throw, so every read is pcall'd.

local PlayerView = {}

-- Reads one number field from a player, or the fallback.
function PlayerView.number(player, key, fallback)
    local ok, value = pcall(function()
        return player[key]
    end)
    if ok and type(value) == "number" then
        return value
    end
    return fallback
end

-- Reads one string field from a player, or nil.
function PlayerView.string(player, key)
    local ok, value = pcall(function()
        return player[key]
    end)
    if ok and type(value) == "string" then
        return value
    end
    return nil
end

-- True when the player is currently alive in the world.
function PlayerView.isAlive(player)
    local ok, alive = pcall(function()
        return player.isAlive
    end)
    return ok and alive == true
end

-- True when the player is an AI bot.
function PlayerView.isBot(player)
    local ok, bot = pcall(function()
        return player.isBot
    end)
    return ok and bot == true
end

-- True when the player is the listen-server host's own local player.
function PlayerView.isLocal(player)
    local ok, isLocal = pcall(function()
        return player.isLocal == true
    end)
    return ok and isLocal
end

-- Kyber team id of the player, or the fallback.
function PlayerView.team(player, fallback)
    return PlayerView.number(player, "team", fallback)
end

-- Kyber user id (playerId) as a decimal string, or nil.
function PlayerView.kyberUserId(player)
    local idNumber = PlayerView.number(player, "playerId", nil)
    if math.type(idNumber) == "integer" then
        return tostring(idNumber)
    elseif type(idNumber) == "number" then
        return string.format("%.0f", idNumber)
    end
    return nil
end

-- Stable per-player key: the Kyber user id when present, else the persona name.
function PlayerView.trackKey(player)
    local persona = PlayerView.string(player, "name") or ""
    local id = PlayerView.kyberUserId(player)
    if id ~= nil then
        return "id:" .. id
    end
    return "name:" .. persona
end

-- Key for one game client while it is in the server: the engine player's handle, so two clients on one account stay
-- apart; the account key when Kyber gives no handle.
function PlayerView.clientKey(player)
    local handle = PlayerView.number(player, "handle", nil)
    if handle ~= nil then
        return string.format("handle:%.0f", handle)
    end
    return PlayerView.trackKey(player)
end

-- Every player PlayerManager knows, or nil when the list is unavailable.
function PlayerView.all()
    if PlayerManager == nil then
        return nil
    end
    local ok, list = pcall(PlayerManager.GetPlayers)
    if not ok or type(list) ~= "table" then
        return nil
    end
    return list
end

-- Every non-bot player PlayerManager knows (empty when the list is unavailable).
function PlayerView.humans()
    local humans = {}
    for _, player in ipairs(PlayerView.all() or {}) do
        if not PlayerView.isBot(player) then
            humans[#humans + 1] = player
        end
    end
    return humans
end

return PlayerView
