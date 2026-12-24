-- Tests for the 2026-11-25 review findings in the plugin: the decided behavior, so they fail until the fixes land.

local T = require("testing")
local FakeKyber = require("fake_kyber")
local JsonDecode = require("common/json_decode")
local Scenarios = require("scenarios")

local realGetenv = os.getenv
local TESTS_DIR = string.match(debug.getinfo(1, "S").source, "^@(.*)[/\\][^/\\]*$") or "."
local FIXTURES_DIR = TESTS_DIR .. "/../../server/gc-battle/tests/fixtures/plugin"

-- Runs body(env, files) on a fresh plugin instance and returns the env; real globals are restored afterwards.
local function run(body)
    local saved = {
        print = print,
        getenv = os.getenv,
        searchers = package.searchers,
        EventManager = EventManager,
        PlayerManager = PlayerManager,
        Console = Console,
        SocketManager = SocketManager,
    }
    local env = FakeKyber.new()
    local files = {}
    env.pluginRoot = PLUGIN_ROOT
    env:install(PLUGIN_ROOT, files)
    env.load = function()
        env:loadPlugin(PLUGIN_ROOT)
    end
    local ok, err = pcall(body, env, files)
    print, os.getenv, package.searchers = saved.print, saved.getenv, saved.searchers
    EventManager, PlayerManager, Console, SocketManager = saved.EventManager, saved.PlayerManager, saved.Console, saved.SocketManager
    if not ok then
        error(err, 0)
    end
    return env
end

-- Fires Server:UpdatePre in steps for seconds of simulated time.
local function tick(env, seconds, step)
    step = step or 0.5
    local elapsed = 0
    while elapsed < seconds do
        env:fire("Server:UpdatePre", step)
        elapsed = elapsed + step
    end
end

-- Trace lines that start with prefix.
local function linesWith(trace, prefix)
    local out = {}
    for _, line in ipairs(trace) do
        if string.sub(line, 1, #prefix) == prefix then
            out[#out + 1] = line
        end
    end
    return out
end

-- Raw JSON text of every GC_EVENT line.
local function rawEvents(trace)
    local out = {}
    for _, line in ipairs(linesWith(trace, "print GC_EVENT ")) do
        out[#out + 1] = string.sub(line, #"print GC_EVENT " + 1)
    end
    return out
end

-- Decoded GC_EVENT bodies.
local function events(trace)
    local out = {}
    for _, raw in ipairs(rawEvents(trace)) do
        out[#out + 1] = JsonDecode.decode(raw)
    end
    return out
end

-- Number of trace lines equal to line.
local function count(trace, line)
    local total = 0
    for _, each in ipairs(trace) do
        if each == line then
            total = total + 1
        end
    end
    return total
end

-- True when some trace line starts with prefix and contains needle.
local function sent(trace, prefix, needle)
    for _, line in ipairs(linesWith(trace, prefix)) do
        if string.find(line, needle, 1, true) then
            return true
        end
    end
    return false
end

-- A kit object the way Kyber exposes activeKit.
local function kit(name)
    return { Name = name, typeInfo = { name = "SoldierKit" } }
end

-- Loads the plugin on Endor with the base config (patched by edit) and joins Ada on team 1.
local function startMatch(env, files, edit)
    local config = Scenarios.baseConfig()
    if edit then
        edit(config)
    end
    files["gc-config"] = function()
        return config
    end
    local ada = env:addPlayer({ name = "Ada", playerId = 42, team = 1, isBot = false, isAlive = false, score = 0, kills = 0, deaths = 0, activeKit = kit("Kits/Death") })
    env.load()
    env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
    env:fire("ServerPlayer:Joined", ada)
    tick(env, 1)
    return ada, config
end

T.test("review: team totals count bots and roster humans; strangers off the roster never count", function()
    local Scoreboard = require("gc/scoreboard")
    local score, kills = Scoreboard.teamTotals({
        { team = 1, score = 10, kills = 2, playerID = "0" },
        { team = 2, score = 5, kills = 1, playerID = "1" },
        { team = 2, score = 50, kills = 4, isBot = true },
        { team = 1, score = 100, kills = 9 },
    })
    T.eq(score, { ["1"] = 10, ["2"] = 55 }, "bots skipped or a stranger counted in team score")
    T.eq(kills, { ["1"] = 2, ["2"] = 5 }, "bots skipped or a stranger counted in team kills")
end)

T.test("review: in singleplayer a bot side that outscores the human side wins", function()
    local env = run(function(env, files)
        local ada = startMatch(env, files, function(config)
            config.players = { { playerID = "0", name = "Ada", side = "a", kyberUserId = "42" } }
        end)
        local foe = env:addPlayer({ name = "BotB", playerId = 901, team = 2, isBot = true, isAlive = true, score = 500, kills = 20, activeKit = kit("Kits/Trooper") })
        env:fire("ServerPlayer:Joined", foe)
        ada.score = 5
        tick(env, 2)
        env:fire("Level:Complete")
        tick(env, 1)
    end)
    local body = events(env.trace)[1]
    T.eq(body.winnerTeam, 2, "human-only score picked the losing human side")
    T.eq(body.winnerSource, "scoreboard", "an undeclared end did not say it guessed")
end)

T.test("review: the mode's declared winner is reported even when the other side outscored it", function()
    local env = run(function(env, files)
        local ada = startMatch(env, files, function(config)
            config.players = { { playerID = "0", name = "Ada", side = "a", kyberUserId = "42" } }
        end)
        local foe = env:addPlayer({ name = "BotB", playerId = 901, team = 2, isBot = true, isAlive = true, score = 500, kills = 20, activeKit = kit("Kits/Trooper") })
        env:fire("ServerPlayer:Joined", foe)
        ada.score = 5
        tick(env, 2)
        env:fire("Level:Complete", 1)
        tick(env, 1)
    end)
    local body = events(env.trace)[1]
    T.eq({ body.winnerTeam, body.loserTeam, body.tie, body.winnerSource }, { 1, 2, false, "game" }, "scoreboard overrode the mode's winner")
end)

T.test("review: a declared draw reports a tie with no winner", function()
    local env = run(function(env, files)
        startMatch(env, files)
        env:fire("Level:Complete", 0)
        tick(env, 1)
    end)
    local body = events(env.trace)[1]
    T.eq({ body.winnerTeam, body.tie, body.winnerSource }, { nil, true, "game" }, "a declared draw was not a tie")
end)

T.test("review: an empty ledger side encodes as a JSON object, not an array", function()
    local env = run(function(env, files)
        startMatch(env, files, function(config)
            config.budget = { a = {}, b = {} }
        end)
        env:fire("Level:Complete")
        tick(env, 1)
    end)
    local raw = rawEvents(env.trace)[1]
    T.contains(raw, '"reinforcementsUsed":{"a":{},"b":{}}', "empty ledger side sent as []")
    T.contains(raw, '"reinforcementsRemaining":{"a":{},"b":{}}', "empty remaining side sent as []")
end)

-- Loads a fresh common/http with the fake globals and runs body(Http); globals are restored afterwards.
local function withHttp(env, body)
    local saved = { print = print, getenv = os.getenv, searchers = package.searchers, loaded = package.loaded["common/http"] }
    local searchers = package.searchers
    env:install(PLUGIN_ROOT, {})
    package.searchers = searchers
    package.loaded["common/http"] = nil
    local Http = require("common/http")
    local ok, err = pcall(body, Http)
    print, os.getenv, package.searchers = saved.print, saved.getenv, saved.searchers
    package.loaded["common/http"] = saved.loaded
    if not ok then
        error(err, 0)
    end
end

T.test("review: a 4xx reply logs the dropped event with its status", function()
    local env = FakeKyber.new()
    env.httpReply = "HTTP/1.1 400 Bad Request\r\n\r\n"
    withHttp(env, function(Http)
        Http.configure(4100, "s3cret")
        Http.enqueue("{}")
        Http.pump(20)
    end)
    T.contains(table.concat(env.trace, "\n"), "dropped event (status 400)", "4xx treated as delivered")
end)

T.test("review: a read that throws is retried instead of dropping the event", function()
    local env = FakeKyber.new()
    env.recvThrows = 1
    withHttp(env, function(Http)
        Http.configure(4100, "s3cret")
        Http.enqueue("{}")
        for _ = 1, 20 do
            Http.pump(4)
            Http.advance(1)
        end
    end)
    T.eq(count(env.trace, "socket connect 127.0.0.1:4100"), 2, "a throwing read dropped the event")
end)

T.test("review: a retrying event keeps the secret it was queued with", function()
    local env = FakeKyber.new()
    env.socketStalls = true
    withHttp(env, function(Http)
        Http.configure(4100, "old")
        Http.enqueue("{}")
        Http.pump(4)
        Http.configure(4100, "new")
        env.socketStalls = false
        for _ = 1, 20 do
            Http.pump(4)
        end
    end)
    T.ok(sent(env.trace, "socket send ", "X-Gc-Secret: old"), "a queued event was sent with the next match's secret")
end)

T.test("review: a match-end survives 5 s of refused connects and the move to the FrontEnd", function()
    local env = run(function(env, files)
        startMatch(env, files)
        env.socketFails = true
        env:fire("Level:Complete")
        tick(env, 5, 0.1)
        env:fire("Level:Loaded", "Levels/FrontEnd/FrontEnd", "")
        env.socketFails = false
        tick(env, 60, 0.5)
    end)
    T.ok(sent(env.trace, "socket send ", '"kind":"match-end"'), "the match-end was lost after a short outage")
end)

T.test("review: a connect that never completes times out and is retried", function()
    local env = run(function(env, files)
        startMatch(env, files)
        env.socketStalls = true
        env:fire("Level:Complete")
        tick(env, 30, 0.5)
    end)
    T.ok(count(env.trace, "socket connect 127.0.0.1:4100") >= 2, "a stalled connect blocked the event queue forever")
end)

T.test("review: loading the FrontEnd before Level:Complete reports an abort for the match", function()
    local env = run(function(env, files)
        startMatch(env, files)
        tick(env, 3)
        env:fire("Level:Loaded", "Levels/FrontEnd/FrontEnd", "")
        tick(env, 1)
    end)
    local body = events(env.trace)[1]
    T.ok(body ~= nil, "an aborted match sent no event")
    T.eq(body.kind, "match-abort", "an aborted match sent no abort")
    T.eq(body.matchKey, "match:endor:ground:1:0")
end)

T.test("review: loading another level before Level:Complete reports an abort for the old match", function()
    local env = run(function(env, files)
        startMatch(env, files)
        tick(env, 3)
        env:fire("Level:Loaded", "Levels/MP/Hoth/Hoth", "Mode5")
        tick(env, 1)
    end)
    local body = events(env.trace)[1]
    T.ok(body ~= nil and body.kind == "match-abort", "a replaced match was never reported")
    T.eq(body.map, "Levels/MP/Endor/Endor")
end)

T.test("review: a listen link keeps a queued match-end when chat lines overflow the queue", function()
    local saved = os.getenv
    os.getenv = function(name)
        return name == "KYBER_DEDICATED_SERVER" and "1" or nil
    end
    local Link = require("common/link")
    local link = Link.listen(4300, "key", "s3cret")
    os.getenv = saved
    link:send({ t = "event", kind = "match-end" })
    for index = 1, Link.MAX_QUEUE + 10 do
        link:send({ t = "chat", text = "line " .. index })
    end
    T.contains(table.concat(link.queue), '"kind":"match-end"', "chat lines evicted the queued match-end")
end)

T.test("review: a listen link's queued match-end survives the next Level:Loaded", function()
    local Session = require("gc/session")
    local env = FakeKyber.new()
    local files = {}
    local saved = { print = print, getenv = os.getenv, searchers = package.searchers }
    env:install(PLUGIN_ROOT, files)
    env.envVars.KYBER_DEDICATED_SERVER = "1"
    local config = Scenarios.baseConfig()
    config.link = { mode = "listen", port = 4300 }
    files["gc-config"] = function()
        return config
    end
    local ok, err = pcall(function()
        local session = Session.new()
        session:applyConfig(config)
        session.active = true
        session:reportMatchEnd()
        session:onLevelLoaded("Levels/MP/Hoth/Hoth", "Mode5")
        T.ok(session.link ~= nil, "no link after the next level")
        T.contains(table.concat(session.link.queue), '"kind":"match-end"', "the next level threw away the unsent match-end")
    end)
    print, os.getenv, package.searchers = saved.print, saved.getenv, saved.searchers
    if not ok then
        error(err, 0)
    end
end)

T.test("review: the battlepoint cheat and forced windowed mode stay off without the dev env var", function()
    local env = run(function(env, files)
        startMatch(env, files)
        tick(env, 10)
    end)
    T.eq(#linesWith(env.trace, "SetBattlepoints "), 0, "battlepoint cheat ran in a normal match")
    T.eq(#linesWith(env.trace, "Execute Render.FullscreenEnable"), 0, "forced windowed mode ran in a normal match")
end)

T.test("review: the dev env var turns the battlepoint cheat and windowed mode on", function()
    local env = run(function(env, files)
        env.envVars.GC_DEV = "1"
        startMatch(env, files)
        tick(env, 10)
    end)
    T.ok(#linesWith(env.trace, "SetBattlepoints ") > 0, "GC_DEV=1 gave no battlepoints")
    T.ok(#linesWith(env.trace, "Execute Render.FullscreenEnable 0") > 0, "GC_DEV=1 did not force windowed mode")
end)

T.test("review: GC_BOT_BP_RATE multiplies what a bot earned, in dev runs only", function()
    local function earned(dev)
        local bot
        local env = run(function(env, files)
            env.envVars.GC_DEV = dev
            env.envVars.GC_BOT_BP_RATE = "4"
            bot = env:addPlayer({ name = "BotR", playerId = 902, team = 2, isBot = true, isAlive = true, battlepoints = 100, activeKit = kit("Kits/Trooper") })
            startMatch(env, files)
            tick(env, 3)
            bot.battlepoints = 150
            tick(env, 3)
        end)
        return bot.battlepoints
    end
    T.eq(earned("1"), 300, "50 earned at rate 4 gives 200")
    T.eq(earned(nil), 150, "no scaling without GC_DEV=1")
end)

T.test("review: a level loaded without a mode name does not report the previous level's mode", function()
    local env = run(function(env, files)
        startMatch(env, files)
        env:fire("Level:Loaded", "Levels/MP/Hoth/Hoth", nil)
        tick(env, 1)
        env:fire("Level:Complete")
        tick(env, 1)
    end)
    for _, body in ipairs(events(env.trace)) do
        if body.kind == "match-end" then
            T.ok(body.mode ~= "Mode1", "the Hoth match reported Endor's mode")
        end
    end
end)

T.test("review: a 64-bit Kyber user id keeps every digit", function()
    local PlayerView = require("gc/player_view")
    T.eq(PlayerView.kyberUserId({ playerId = 1152921504606846977 }), "1152921504606846977", "a large id was rounded")
end)

T.test("review: a parked server re-applies the unlock mask for a new match when the team stays the same", function()
    local env = run(function(env, files)
        local config = Scenarios.baseConfig()
        config.revokedUnlocks = { a = { 1 }, b = {}, any = {} }
        files["gc-config"] = function()
            return config
        end
        local ada = env:addPlayer({ name = "Ada", playerId = 42, team = 1, isBot = false, isAlive = false, activeKit = kit("Kits/Death") })
        env.load()
        env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
        env:fire("ServerPlayer:Joined", ada)
        tick(env, 10)
        env:fire("Level:Complete")
        config = Scenarios.baseConfig()
        config.revokedUnlocks = { a = { 9 }, b = {}, any = {} }
        env:fire("Level:Loaded", "Levels/MP/Hoth/Hoth", "Mode5")
        tick(env, 10)
    end)
    T.ok(count(env.trace, "SetRevokedUnlocks Ada {1=9}") >= 1, "the second match kept the first match's unlock mask")
end)

T.test("review: json encodes object keys in sorted order so event bodies are byte-stable", function()
    T.eq(require("common/json").encode({ b = 1, a = 2, c = { z = 1, y = 2 } }), '{"a":2,"b":1,"c":{"y":2,"z":1}}', "object keys in hash order")
end)

T.test("review: json decode refuses malformed numbers instead of dropping them", function()
    for _, text in ipairs({ "[1e]", "01", "[1.]", "[1-2]" }) do
        T.ok(not pcall(JsonDecode.decode, text), "malformed number accepted: " .. text)
    end
end)

T.test("review: json decode turns a surrogate pair into one 4-byte UTF-8 character", function()
    local ok, value = pcall(JsonDecode.decode, '"\\ud83d\\ude00"')
    T.ok(ok, tostring(value))
    T.eq(value, "\u{1F600}", "surrogate pair decoded as two 3-byte sequences")
end)

T.test("review: json decode reports a signed or non-hex \\u escape as a JSON error", function()
    for _, text in ipairs({ '"\\u-001"', '"\\u00zz"' }) do
        local ok, err = pcall(JsonDecode.decode, text)
        T.ok(not ok, "bad escape accepted: " .. text)
        T.contains(tostring(err), "unicode escape", "bad escape threw a non-JSON error")
    end
end)

T.test("review: a human the engine keeps moving back is re-seated with backoff, not every second", function()
    local env = run(function(env, files)
        local config = Scenarios.baseConfig()
        config.teams = { ["1"] = "b", ["2"] = "a" }
        files["gc-config"] = function()
            return config
        end
        local ada = env:addPlayer({ name = "Ada", playerId = 42, team = 1, isBot = false, isAlive = false, activeKit = kit("Kits/Death") })
        env.load()
        env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
        env:fire("ServerPlayer:Joined", ada)
        for _ = 1, 60 do
            tick(env, 1)
            ada.team = 1
        end
    end)
    T.ok(#linesWith(env.trace, "SetTeam Ada ") <= 8, "re-seated every second: " .. #linesWith(env.trace, "SetTeam Ada "))
end)

T.test("review: GC_SPLIT_HUMANS puts the two clients of one account on opposite sides", function()
    local second
    run(function(env, files)
        env.envVars.GC_SPLIT_HUMANS = "1"
        local config = Scenarios.baseConfig()
        config.teams = { ["1"] = "a", ["2"] = "b" }
        files["gc-config"] = function()
            return config
        end
        local first = env:addPlayer({ name = "Ada", playerId = 42, team = 1, isBot = false, isAlive = false, activeKit = kit("Kits/Death") })
        second = env:addPlayer({ name = "Ada", playerId = 42, team = 1, isBot = false, isAlive = false, activeKit = kit("Kits/Death") })
        env.load()
        env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
        env:fire("ServerPlayer:Joined", first)
        env:fire("ServerPlayer:Joined", second)
        for _ = 1, 5 do
            tick(env, 1)
        end
        T.eq(first.team, 1)
    end)
    T.eq(second.team, 2)
end)

-- Plugin match-end and abort bodies for the Lua-to-Rust contract, by fixture name.
local function contractBodies()
    local bodies = {}
    local function firstEvent(env)
        return rawEvents(env.trace)[1]
    end
    bodies["normal-win"] = firstEvent(run(function(env, files)
        local ada = startMatch(env, files)
        ada.score = 300
        ada.kills = 3
        tick(env, 2)
        env:fire("Level:Complete")
        tick(env, 1)
    end))
    bodies["shop-off"] = firstEvent(run(function(env, files)
        local ada = startMatch(env, files, function(config)
            config.budget = { a = {}, b = {} }
        end)
        ada.score = 10
        env:fire("Level:Complete")
        tick(env, 1)
    end))
    bodies["bots-win"] = firstEvent(run(function(env, files)
        local ada = startMatch(env, files)
        local foe = env:addPlayer({ name = "BotB", playerId = 901, team = 2, isBot = true, isAlive = true, score = 900, kills = 30, activeKit = kit("Kits/Trooper") })
        env:fire("ServerPlayer:Joined", foe)
        ada.score = 5
        tick(env, 2)
        env:fire("Level:Complete")
        tick(env, 1)
    end))
    bodies["tie"] = firstEvent(run(function(env, files)
        startMatch(env, files)
        env:fire("Level:Complete")
        tick(env, 1)
    end))
    bodies["abort"] = firstEvent(run(function(env, files)
        startMatch(env, files)
        tick(env, 2)
        env:fire("Level:Loaded", "Levels/FrontEnd/FrontEnd", "")
        tick(env, 1)
    end))
    return bodies
end

T.test("review: plugin event bodies match the committed Lua-to-Rust contract fixtures", function()
    local write = realGetenv("GC_WRITE_FIXTURES") == "1"
    local stale = {}
    for name, body in pairs(contractBodies()) do
        local path = FIXTURES_DIR .. "/" .. name .. ".json"
        if body == nil then
            stale[#stale + 1] = name .. " (no event)"
        elseif write then
            local file = assert(io.open(path, "wb"))
            file:write(body, "\n")
            file:close()
        else
            local file = io.open(path, "rb")
            local committed = file and file:read("a") or ""
            if file then
                file:close()
            end
            if committed ~= body .. "\n" then
                stale[#stale + 1] = name
            end
        end
    end
    table.sort(stale)
    T.eq(stale, {}, "plugin bodies differ from server/gc-battle/tests/fixtures/plugin (rerun with GC_WRITE_FIXTURES=1)")
end)

T.test("review: a missing gc-config after a match idles the plugin and suppresses bots until the next battle", function()
    local env = run(function(env, files)
        local ada = startMatch(env, files)
        env:fire("Level:Complete")
        tick(env, 1)
        -- Staging clears gc-config.lua on battle end, then hold_on_server reloads the map.
        files["gc-config"] = nil
        env:fire("Level:Loaded", "Levels/MP/Hoth/Hoth", "Mode5")
        tick(env, 5)
        -- A spurious Level:Complete during idle hold must not emit a match event.
        env:fire("Level:Complete")
        tick(env, 1)
        -- Next battle writes a fresh gc-config.lua and loads the next map while Ada stayed connected.
        local nextConfig = Scenarios.baseConfig()
        nextConfig.matchKey = "battle-2"
        files["gc-config"] = function()
            return nextConfig
        end
        env:fire("Level:Loaded", "Levels/MP/Naboo/Naboo", "Mode1")
        tick(env, 1)
        env:fire("Level:Complete")
        tick(env, 1)
        T.ok(ada ~= nil)
    end)
    T.ok(#linesWith(env.trace, "Execute AutoPlayers.AllowAddAutoFillPlayers 0") > 0, "idle hold suppresses bots")
    local bodies = events(env.trace)
    T.eq(#bodies, 2, "only the two battles posted match-end (idle hold never ended or leaked)")
    T.eq(bodies[2].matchKey, "battle-2")
end)
