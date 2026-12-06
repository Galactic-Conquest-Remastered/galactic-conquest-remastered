-- Tests the chat relay: which battle lines go up, who sees campaign lines, and the first-spawn replay.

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

-- Runs body with fake Kyber globals, a relay over a fake link, and three spawned (ready) players; globals are restored after.
local function withRelay(body)
    local saved = { print = print, getenv = os.getenv, searchers = package.searchers, PlayerManager = PlayerManager, Console = Console }
    local env = FakeKyber.new()
    local searchers = package.searchers
    env:install(PLUGIN_ROOT, {})
    package.searchers = searchers
    package.loaded["gc/chat_relay"], package.loaded["gc/player_view"], package.loaded["gc/delivery"] = nil, nil, nil
    local ChatRelay, Delivery = require("gc/chat_relay"), require("gc/delivery")
    local players = {
        host = env:addPlayer({ name = "Leia", team = 1, isLocal = true, playerId = 11 }),
        rebel = env:addPlayer({ name = "Wedge", team = 1, playerId = 12 }),
        imperial = env:addPlayer({ name = "Vader", team = 2, playerId = 13 }),
        bot = env:addPlayer({ name = "Bot", team = 2, isBot = true }),
    }
    local link = fakeLink()
    local delivery = Delivery.new()
    for _, player in ipairs({ players.host, players.rebel, players.imperial }) do
        delivery:markReady(player)
    end
    local ok, err = pcall(body, ChatRelay.new(link, delivery), link, players, env, delivery)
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

T.test("chat relay: campaign lines reach their readers, the host through Kyber.dll and others over admin chat", function()
    withRelay(function(relay, _, _, env)
        relay:receive({ { t = "show", team = 1, lines = { "Han: hold Hoth" }, replay = false } })
        relay:receive({ { t = "show", lines = { "Lando: hello" }, replay = false } })
        T.eq(env.trace, {
            "PushLocalChat Han: hold Hoth",
            "chat Wedge Han: hold Hoth",
            "PushLocalChat Lando: hello",
            "chat Wedge Lando: hello",
            "chat Vader Lando: hello",
        })
    end)
end)

T.test("chat relay: replayed messages wait for a first spawn, the newest ten are kept, and bots get none", function()
    withRelay(function(relay, _, players, env)
        local messages = {}
        for index = 1, 12 do
            messages[index] = { t = "show", lines = { "Han: line " .. index, "Han: more " .. index }, replay = true }
        end
        relay:receive(messages)
        T.eq(env.trace, {}, "replay is not shown at once")
        relay:onSpawned(players.bot)
        T.eq(env.trace, {}, "bots have no connection to send to")
        relay:onSpawned(players.imperial)
        relay:onSpawned(players.imperial)
        T.eq(#env.trace, 20, "ten messages of two lines, once")
        T.eq(env.trace[1], "chat Vader Han: line 3")
        T.eq(env.trace[2], "chat Vader Han: more 3")
    end)
end)

T.test("chat relay: a reconnected link starts its replay over instead of doubling it", function()
    withRelay(function(relay, link, players, env)
        link.opens = 1
        relay:receive({ { t = "show", lines = { "Han: one" }, replay = true } })
        link.opens = 2
        relay:receive({ { t = "show", lines = { "Han: one" }, replay = true } })
        relay:onSpawned(players.rebel)
        T.eq(env.trace, { "chat Wedge Han: one" })
    end)
end)

T.test("chat relay: a client still loading in gets no admin chat, and its first spawn replays what it missed", function()
    withRelay(function(relay, _, players, env, delivery)
        delivery:forget(players.rebel)
        relay:receive({ { t = "show", team = 1, lines = { "Han: hold Hoth" }, replay = false } })
        T.eq(env.trace, { "PushLocalChat Han: hold Hoth" }, "nothing goes to the loading client")
        T.eq(delivery:markReady(players.rebel), true, "first spawn")
        T.eq(delivery:markReady(players.rebel), false, "later spawns")
        relay:onSpawned(players.rebel)
        T.eq(env.trace, { "PushLocalChat Han: hold Hoth", "chat Wedge Han: hold Hoth" })
    end)
end)

T.test("chat relay: a long line is cut without splitting a character", function()
    withRelay(function(relay, link, players)
        relay:heard(players.rebel, string.rep("a", 399) .. "\u{e9}tail", 0)
        T.eq(link.sent[1].text, string.rep("a", 399))
    end)
end)
