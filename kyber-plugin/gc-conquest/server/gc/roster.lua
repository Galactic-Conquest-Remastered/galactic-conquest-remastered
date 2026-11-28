-- Latest stats row per player for one match, plus the set of kit names seen.

local PlayerView = require("gc/player_view")

local Roster = {}
Roster.__index = Roster

-- New empty roster that maps personas through config and reads kits with kitReader.
function Roster.new(config, kitReader)
    return setmetatable({ config = config, kitReader = kitReader, rows = {}, seen = {} }, Roster)
end

-- Stable roster key for one player: Kyber user id when known, else persona.
local function rosterKey(persona, kyberUserId)
    if kyberUserId ~= nil and kyberUserId ~= "" then
        return "id:" .. kyberUserId
    end
    return "name:" .. (persona or "")
end

-- Reads the stats a ServerPlayer exposes into one row and records its kit as seen.
function Roster:snapshot(player)
    if player == nil then
        return nil
    end
    local persona = PlayerView.string(player, "name") or ""
    local kyberUserId = PlayerView.kyberUserId(player)
    local kit = self.kitReader:read(player)
    if kit ~= nil then
        self.seen[kit] = true
    end
    local bot = PlayerView.isBot(player)
    local kills = math.max(0, math.floor(PlayerView.number(player, "kills", 0)))
    local assists = math.max(0, math.floor(PlayerView.number(player, "assists", 0)))
    local deaths = math.max(0, math.floor(PlayerView.number(player, "deaths", 0)))
    local score = math.max(0, math.floor(PlayerView.number(player, "score", 0)))
    return {
        personaName = persona,
        kyberUserId = kyberUserId,
        team = PlayerView.team(player, nil),
        kills = kills,
        assists = assists,
        eliminations = kills + assists,
        deaths = deaths,
        score = score,
        battlepoints = math.max(0, math.floor(PlayerView.number(player, "battlepoints", 0))),
        afkTime = math.max(0, PlayerView.number(player, "afkTime", 0)),
        kit = kit,
        isBot = bot,
        playerID = self.config:gcPlayerId(persona, kyberUserId),
    }
end

-- Stores a fresh snapshot for a player, keeping the last known weapon when none is given.
function Roster:remember(player, weapon)
    local row = self:snapshot(player)
    if row == nil then
        return
    end
    if type(weapon) == "string" and weapon ~= "" then
        row.lastWeapon = weapon
    end
    local key = rosterKey(row.personaName, row.kyberUserId)
    local previous = self.rows[key]
    if previous ~= nil and previous.lastWeapon ~= nil and row.lastWeapon == nil then
        row.lastWeapon = previous.lastWeapon
    end
    self.rows[key] = row
end

-- Kit names seen this match, sorted.
function Roster:seenKits()
    local list = {}
    for name in pairs(self.seen) do
        list[#list + 1] = name
    end
    table.sort(list)
    return list
end

return Roster
