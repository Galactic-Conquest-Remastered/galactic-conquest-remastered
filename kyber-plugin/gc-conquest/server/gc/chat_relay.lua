-- Sends a battle's in-game all and team chat up to the campaign over the link. Campaign chat is never shown in game
-- (user 2026-12-20). Chat text is never printed: the server log is read by tools, and player text in it could pass
-- for a plugin line.

local PlayerView = require("gc/player_view")

local ChatRelay = {}
ChatRelay.__index = ChatRelay

-- Longest battle line sent up, in bytes; the master cuts it further.
ChatRelay.MAX_TEXT = 400
-- In-game chat channel numbers as ServerPlayer:SendMessage reports them. 0 is all chat. The release
-- game swaps the SDK's Group (1) and Team (2), so team chat is expected as 1 and squad chat (2) stays
-- in game. Not yet checked live: a wrong guess sends squad chat to the campaign's team tab, which only
-- the same side reads.
ChatRelay.CHANNELS = { [0] = "all", [1] = "team" }

-- New relay over `link` (nil when the match has no link).
function ChatRelay.new(link)
    return setmetatable({ link = link }, ChatRelay)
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

return ChatRelay
