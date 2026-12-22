-- Tests the chat relay: which battle lines go up, and that campaign chat never shows in game.

local T = require("testing")
local FakeKyber = require("fake_kyber")

-- A link stand-in that records what the relay sends.
local function fakeLink()
    local link = { sent = {}, opens = 0 }
    function link:send(message)
        self.sent[#self.sent + 1] = message
    end
    return link
end

-- Runs body with fake Kyber globals, a relay over a fake link, the listen host, two remote humans and a bot; globals are restored after.
local function withRelay(body)
    local saved = { print = print, getenv = os.getenv, searchers = package.searchers, PlayerManager = PlayerManager, Console = Console }
    local env = FakeKyber.new()
    local searchers = package.searchers
    env:install(PLUGIN_ROOT, {})
    package.searchers = searchers
    package.loaded["gc/chat_relay"], package.loaded["gc/player_view"] = nil, nil
    local ChatRelay = require("gc/chat_relay")
    local players = {
        host = env:addPlayer({ name = "Leia", team = 1, isLocal = true, playerId = 11 }),
        rebel = env:addPlayer({ name = "Wedge", team = 1, playerId = 12 }),
        imperial = env:addPlayer({ name = "Vader", team = 2, playerId = 13 }),
        bot = env:addPlayer({ name = "Bot", team = 2, isBot = true }),
    }
    local link = fakeLink()
    local ok, err = pcall(body, ChatRelay.new(link), link, players, env)
    print, os.getenv, package.searchers = saved.print, saved.getenv, saved.searchers
    PlayerManager, Console = saved.PlayerManager, saved.Console
    if not ok then
        error(err, 0)
    end
end

T.test("chat relay: all and team lines go up with the speaker; squad lines and bots stay in game", function()
    withRelay(function(relay, link, players)
        relay:heard(players.imperial, "surrender", 0)
        relay:heard(players.rebel, "flank", 1)
        relay:heard(players.rebel, "squad only", 2)
        relay:heard(players.bot, "beep", 0)
        relay:heard(players.rebel, "", 0)
        players.rebel.team = 0
        relay:heard(players.rebel, "team chat before picking a team", 1)
        T.eq(link.sent, {
            { t = "said", channel = "all", team = 2, persona = "Vader", userId = "13", text = "surrender" },
            { t = "said", channel = "team", team = 1, persona = "Wedge", userId = "12", text = "flank" },
        })
    end)
end)

T.test("chat relay: campaign chat from the master is never shown in game", function()
    withRelay(function(relay, _, players, env)
        T.eq(relay.receive, nil, "the relay takes no campaign lines")
        T.eq(relay.onSpawned, nil, "and replays none on a spawn")
        T.eq(env.trace, {})
    end)
end)

T.test("chat relay: a long line is cut without splitting a character", function()
    withRelay(function(relay, link, players)
        relay:heard(players.rebel, string.rep("a", 399) .. "\u{e9}tail", 0)
        T.eq(link.sent[1].text, string.rep("a", 399))
    end)
end)
