-- Carries chat between the battle and the campaign over the link. Chat text is never printed: the server
-- log is read by tools, and player text in it could pass for a plugin line.

local PlayerView = require("gc/player_view")

local ChatRelay = {}
ChatRelay.__index = ChatRelay

-- Campaign messages kept to replay to a player on their first spawn (the chat design's "last ~10").
ChatRelay.REPLAY = 10
-- Longest battle line sent up, in bytes; the master cuts it further.
ChatRelay.MAX_TEXT = 400
-- In-game chat channel numbers as ServerPlayer:SendMessage reports them. 0 is all chat. The release
-- game swaps the SDK's Group (1) and Team (2), so team chat is expected as 1 and squad chat (2) stays
-- in game. Not yet checked live: a wrong guess sends squad chat to the campaign's team tab, which only
-- the same side reads.
ChatRelay.CHANNELS = { [0] = "all", [1] = "team" }

-- New relay over `link` (nil when the match has no link), showing lines through `delivery`.
function ChatRelay.new(link, delivery)
    return setmetatable({ link = link, delivery = delivery, recent = {}, opens = 0, replayed = {} }, ChatRelay)
end

-- The first `max` bytes of text, cut back so no UTF-8 character is split.
local function cutUtf8(text, max)
    if #text <= max then
        return text
    end
    local cut = max
    while cut > 0 and string.byte(text, cut + 1) >= 0x80 and string.byte(text, cut + 1) < 0xC0 do
        cut = cut - 1
    end
    return string.sub(text, 1, cut)
end

-- The player's Kyber team, or 0 when it is not one of the two battle teams.
local function battleTeam(player)
    local team = PlayerView.team(player, 0)
    if team == 1 or team == 2 then
        return team
    end
    return 0
end

-- ServerPlayer:SendMessage: sends a human's all or team line to the campaign.
function ChatRelay:heard(player, message, channel)
    local name = ChatRelay.CHANNELS[tonumber(channel) or -1]
    if self.link == nil or name == nil or type(message) ~= "string" or message == "" or PlayerView.isBot(player) then
        return
    end
    local team = battleTeam(player)
    if name == "team" and team == 0 then
        return
    end
    self.link:send({
        t = "said",
        channel = name,
        team = team,
        persona = PlayerView.string(player, "name") or "",
        userId = PlayerView.kyberUserId(player),
        text = cutUtf8(message, ChatRelay.MAX_TEXT),
    })
end

-- Handles messages from the master: shows campaign lines now, or keeps replayed ones for later spawns.
-- A fresh connection starts its replay over, so a redial does not keep the old copy.
function ChatRelay:receive(messages)
    if self.link ~= nil and self.link.opens ~= self.opens then
        self.opens = self.link.opens
        self.recent = {}
    end
    for _, message in ipairs(messages) do
        local entry = ChatRelay.entry(message)
        if entry ~= nil then
            self:remember(entry)
            if message.replay ~= true then
                self:showAll(entry)
            end
        end
    end
end

-- A `show` message as a replay entry (its game lines and team), or nil for anything else.
function ChatRelay.entry(message)
    if message.t ~= "show" or type(message.lines) ~= "table" then
        return nil
    end
    local lines = {}
    for _, line in ipairs(message.lines) do
        if type(line) == "string" then
            lines[#lines + 1] = line
        end
    end
    return { lines = lines, team = type(message.team) == "number" and message.team or nil }
end

-- ServerPlayer:Spawned: on a human's first spawn (their team is known by then), replays the recent
-- campaign messages they may read.
function ChatRelay:onSpawned(player)
    local key = PlayerView.trackKey(player)
    if PlayerView.isBot(player) or self.replayed[key] then
        return
    end
    self.replayed[key] = true
    for _, entry in ipairs(self.recent) do
        if self:mayRead(player, entry.team) then
            self:showLines(player, entry.lines)
        end
    end
end

-- ServerPlayer:Disconnect: a player who comes back gets the replay again.
function ChatRelay:forget(player)
    self.replayed[PlayerView.trackKey(player)] = nil
end

-- Keeps a message for replay, dropping the oldest past the limit.
function ChatRelay:remember(entry)
    self.recent[#self.recent + 1] = entry
    while #self.recent > ChatRelay.REPLAY do
        table.remove(self.recent, 1)
    end
end

-- Shows a message to every human who may read it.
function ChatRelay:showAll(entry)
    for _, player in ipairs(PlayerView.humans()) do
        if self:mayRead(player, entry.team) then
            self:showLines(player, entry.lines)
        end
    end
end

-- Shows each game line of one message to one player.
function ChatRelay:showLines(player, lines)
    for _, line in ipairs(lines) do
        self:show(player, line)
    end
end

-- True when a team line is for this player's team, or the line is for everyone.
function ChatRelay:mayRead(player, team)
    return team == nil or PlayerView.team(player, 0) == team
end

-- Shows one line to one player: the listen host's own client through Kyber.dll, others over admin chat.
function ChatRelay:show(player, line)
    if PlayerView.isLocal(player) then
        pcall(function()
            Console.PushLocalChat(line)
        end)
    else
        self.delivery:chat(player, line)
    end
end

return ChatRelay
