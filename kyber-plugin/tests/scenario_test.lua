-- Runs whole-plugin scenarios in the fake Kyber and checks the wire lines and match-end body they produce.

local T = require("testing")
local FakeKyber = require("fake_kyber")
local JsonDecode = require("common/json_decode")
local Scenarios = require("scenarios")

-- Runs one scenario on a fresh plugin instance and returns its trace; real globals are restored afterwards.
local function run(name)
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
    local ok, err = pcall(Scenarios[name], env, files)
    print, os.getenv, package.searchers = saved.print, saved.getenv, saved.searchers
    EventManager, PlayerManager, Console, SocketManager = saved.EventManager, saved.PlayerManager, saved.Console, saved.SocketManager
    if not ok then
        error(err, 0)
    end
    return env.trace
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

-- Decoded bodies of every GC_EVENT line in the trace.
local function events(trace)
    local out = {}
    for _, line in ipairs(linesWith(trace, "print GC_EVENT ")) do
        out[#out + 1] = JsonDecode.decode(string.sub(line, #"print GC_EVENT " + 1))
    end
    return out
end

T.test("scenario: joins get star levels, revoked unlocks, and their own side's counts only, before any spawn", function()
    local trace = run("full_match")
    local ada = linesWith(trace, "chat Ada ")
    T.eq(ada[1], "chat Ada GCS1|2:1")
    T.eq(ada[2], "chat Ada GCU1|S|1|1,2,3,4,5,6,7,8,9,10,11,12")
    T.eq(ada[3], "chat Ada GCU1|A|1|13,14")
    T.eq(ada[4], "chat Ada GCR1|Kits/Death:2:2|Kits/Death-AP:2:2|Kits/Vader:1:1|Kits/ATST:0:0|Kits/ATST:L|Kits/Arc:0:0|Kits/Arc:L")
    T.eq(linesWith(trace, "chat Bob GCR1|")[1], "chat Bob GCR1|Kits/Trooper:3:3|Kits/Luke:1:1|Kits/Arc:0:0|Kits/Arc:L")
    T.eq(linesWith(trace, "chat Bot1 "), {})
    T.eq(linesWith(trace, "chat Cal GCR1|")[1], "chat Cal GCR1|Kits/Death:1:2|Kits/Death-AP:1:2|Kits/Vader:1:1|Kits/ATST:0:0|Kits/ATST:L|Kits/Arc:0:0|Kits/Arc:L",
        "a client that joined but never spawned gets its limits; Kyber.dll holds them until its event stream is up")
end)

T.test("scenario: a joiner gets its limits from its join, or within one resync once the engine gives it a team", function()
    local trace = run("joins_before_spawn")
    local full = "GCR1|Kits/Death:2:2|Kits/Death-AP:2:2|Kits/Vader:1:1|Kits/ATST:0:0|Kits/ATST:L|Kits/Arc:0:0|Kits/Arc:L"
    T.eq(linesWith(trace, "chat Twin GCR1|")[1], "chat Twin " .. full, "a joiner on the host's account is not mistaken for the host")
    local placed
    for index, line in ipairs(trace) do
        if line == "-- engine places Eve" then
            placed = index
        end
    end
    T.ok(placed ~= nil, "scenario marker missing")
    for index, line in ipairs(trace) do
        if string.sub(line, 1, 9) == "chat Eve " then
            T.ok(index > placed, "Eve got a line before she had a side: " .. line)
        end
    end
    T.eq(linesWith(trace, "chat Eve GCS1|")[1], "chat Eve GCS1|2:1")
    T.eq(linesWith(trace, "chat Eve GCR1|")[1], "chat Eve " .. full)
end)

T.test("scenario: a player who stays connected across a level change gets the next battle's seat, mask and limits", function()
    local trace = run("stays_across_level_change")
    local marker
    for index, line in ipairs(trace) do
        if line == "-- next battle" then
            marker = index
        end
    end
    T.ok(marker ~= nil, "scenario marker missing")
    local after = {}
    for index = marker + 1, #trace do
        after[#after + 1] = trace[index]
    end
    T.ok(#linesWith(after, "SetTeam Bob 1") > 0, "Bob is seated on side b's new team")
    T.ok(#linesWith(after, "SetRevokedUnlocks Bob") > 0, "Bob gets the next battle's unlock mask")
    T.ok(#linesWith(after, "chat Bob GCR1|") > 0, "Bob gets the next battle's limits")
end)

T.test("scenario: the listen host's own client gets both teams' revoked unlocks tagged by team, never the any list", function()
    local trace = run("full_match")
    local pushed = linesWith(trace, "PushReinforcements GCU1|")
    T.eq(pushed[1], "PushReinforcements GCU1|S1|3|1,2,3,4,5,6,7,8,9,10,11,12")
    T.eq(pushed[2], "PushReinforcements GCU1|A1|3|13,14")
    T.eq(pushed[3], "PushReinforcements GCU1|S2|4|")
    for _, line in ipairs(pushed) do
        T.ok(string.find(line, "GCU1|[SA][12]|") ~= nil, "untagged local push: " .. line)
    end
end)

T.test("scenario: counted spawns send partial updates, and exhaustion swaps dead holders to the fallback", function()
    local trace = run("full_match")
    -- Ada's first two are full snapshots: on her join and in the first periodic resend.
    local ada = linesWith(trace, "chat Ada GCR1|Kits/Death:")
    T.eq(ada[3], "chat Ada GCR1|Kits/Death:1:2|Kits/Death-AP:1:2")
    T.eq(ada[4], "chat Ada GCR1|Kits/Death:0:2|Kits/Death-AP:0:2")
    T.ok(#linesWith(trace, "SetCustomizationAsset Cal Kit_A_Fallback") > 0, "Cal swapped")
    T.eq(linesWith(trace, "SetCustomizationAsset Ada"), {})
    T.eq(linesWith(trace, "print gc-conquest: bot spawn consumed"), {}, "a bot beside players never takes their hero")
end)

T.test("scenario: match end reports once per level with deaths-only consumption", function()
    local trace = run("full_match")
    local bodies = events(trace)
    T.eq(#bodies, 2)
    local first = bodies[1]
    T.eq(first.kind, "match-end")
    T.eq(first.matchKey, "match:endor:ground:1:0")
    T.eq(first.map, "Levels/MP/Endor/Endor")
    T.eq(first.mode, "Mode1")
    T.eq(first.stage, "ground")
    T.eq(first.winnerTeam, 1)
    T.eq(first.loserTeam, 2)
    T.eq(first.tie, false)
    T.eq(first.teamScore, { ["1"] = 165, ["2"] = 150 })
    T.eq(first.reinforcementsRemaining, { a = { atst = 0, death = 0, vader = 1 }, b = { luke = 1, trooper = 3 } })
    T.eq(first.reinforcementsUsed, { a = { atst = 0, death = 1, vader = 0 }, b = { luke = 0, trooper = 0 } })
    T.eq(first.enforcement, "client-enforced")
    T.eq(first.seenKits, { "Kits/Death", "Kits/Death-AP", "Kits/Vader", "TrooperKitType" })
    T.eq(#first.players, 3)
    T.eq(first.players[1].personaName, "Bob")
    T.eq(first.players[1].lastWeapon, "DC15")
    T.eq(first.players[2].playerID, "0")
    T.eq(bodies[2].map, "Levels/MP/Hoth/Hoth")
    T.eq(bodies[2].reinforcementsRemaining, { a = { death = 5 }, b = {} })
    T.ok(#linesWith(trace, "socket send POST /gc/kyber/event HTTP/1.0\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nX-Gc-Secret: s3cret\r\n") == 1)
    T.ok(#linesWith(trace, "socket connect 127.0.0.1:4200") == 1, "second level uses the reloaded ingest port")
end)

T.test("scenario: a hero who dies is spent; a hero alive at the round's end is not", function()
    local bodies = events(run("hero_survives_round"))
    T.eq(#bodies, 1)
    T.eq(bodies[1].reinforcementsUsed, { a = { vader = 1 }, b = { luke = 0 } })
end)

T.test("scenario: a hold suppresses bots until enough humans join; dev knobs apply", function()
    local trace = run("hold_and_dev_knobs")
    T.ok(#linesWith(trace, "print gc-conquest: holding for players 2/2") == 0)
    T.ok(#linesWith(trace, "print gc-conquest: holding for players 2/3") > 0)
    T.ok(#linesWith(trace, "Execute AutoPlayers.ForceFillGameplayBotsTeam1 0") > 0)
    T.ok(#linesWith(trace, "Execute AutoPlayers.AllowRespawn 0") > 0)
    T.ok(#linesWith(trace, "Execute AutoPlayers.AllowRespawn 1") > 0, "releasing the hold re-enables bot respawns")
    T.ok(#linesWith(trace, "SetTeam Ada 2") == 1)
    T.ok(#linesWith(trace, "print gc-conquest: GC_FORCE_ZERO trooper side=b") == 2, "once per config apply (load and Level:Loaded)")
    T.ok(#linesWith(trace, "DumpAbilities Eve") == 1)
    T.ok(#linesWith(trace, "SetRevokedUnlocks Bot2") > 0, "IOI masks bots")
    T.ok(#linesWith(trace, "Execute AutoPlayers.ForceFillGameplayBotsTeam2 9") > 0, "capacity fill: config cap 20, one fake human on team 1")
    local body = events(trace)[1]
    T.eq(body.tie, true)
    T.eq(body.winnerTeam, nil)
end)

T.test("scenario: without a config the plugin idles, and 5xx replies drop the body after retries", function()
    local trace = run("no_config_then_retry")
    T.eq(trace[1], "print gc-conquest: no server/gc-config.lua; idle until Level:Loaded reload")
    T.ok(#linesWith(trace, "print gc-conquest: gc-config reload failed; keeping previous config") == 1)
    T.ok(#linesWith(trace, "print gc-conquest: ingestPort or secret missing; events stay local") == 1)
    -- The first match ended while no ingest secret was set, so its event stays in the log line only.
    T.ok(#linesWith(trace, "print gc-conquest: dropped event (status 500)") == 1)
    T.eq(events(trace)[2].enforcement, "no-budget")
end)

T.test("scenario: over-long kits are skipped once, failing swaps log once, odd stages become unknown", function()
    local trace = run("edge_units")
    T.ok(#linesWith(trace, "print gc-conquest: skipping GCR entry over line limit") == 1)
    T.ok(#linesWith(trace, "print gc-conquest: SetCustomizationAsset failed for side a") == 1)
    T.ok(#linesWith(trace, "print gc-conquest: kit Name threw") == 1)
    for _, line in ipairs(linesWith(trace, "chat Ada GCR1|")) do
        T.ok(#line - #"chat Ada " <= 180, "line within cap")
    end
    T.eq(events(trace)[1].stage, "unknown")
end)

T.test("scenario: bots beside players spend their own copy of the reinforcements; the AI side spends its stock", function()
    local trace = run("bot_pools")
    T.eq(linesWith(trace, "print gc-conquest: bot spawn consumed"), {
        "print gc-conquest: bot spawn consumed death side=a left=1 pool=bots",
        "print gc-conquest: bot spawn consumed trooper side=b left=2",
    })
    T.eq(linesWith(trace, "chat Ada GCR1|Kits/Death:1:"), {}, "the players' count did not move")
    T.ok(#linesWith(trace, 'SetTeamKitQuotas 1 {Kits/ATST=0,Kits/Arc=0,Kits/Death=1,Kits/Death-AP=1,Kits/Vader=0}') > 0, "team 1 bots see their pool")
    T.ok(#linesWith(trace, 'SetTeamKitQuotas 2 {Kits/Arc=0,Kits/Luke=1,Kits/Trooper=2}') > 0, "AI bots see the purchased stock")
    local body = events(trace)[1]
    T.eq(body.reinforcementsRemaining, { a = { atst = 0, death = 2, vader = 1 }, b = { luke = 1, trooper = 2 } })
    T.eq(body.reinforcementsUsed, { a = { atst = 0, death = 0, vader = 0 }, b = { luke = 0, trooper = 1 } })
end)


T.test("scenario: roster humans are seated on their side's team; strangers and bots are left alone", function()
    local trace = run("team_seating")
    T.eq(#linesWith(trace, "SetTeam Ada 2"), 1)
    T.eq(#linesWith(trace, "SetTeam Bob 1"), 2, "seated on join, then again after the engine moved him")
    T.eq(#linesWith(trace, "SetTeam Zed"), 0)
    T.eq(#linesWith(trace, "SetTeam Bot1"), 0)
    T.eq(#linesWith(trace, "print gc-conquest: seat Ada side=a team=2 ok=true"), 1)
end)

T.test("scenario: a mid-battle joiner the master's roster update names is seated on their side's team", function()
    local trace = run("late_joiner_seating")
    local split = 0
    for index, line in ipairs(trace) do
        if line == "-- roster update" then
            split = index
        end
    end
    T.ok(split > 0, "the roster update was sent")
    local before = { table.unpack(trace, 1, split) }
    local after = { table.unpack(trace, split) }
    T.eq(#linesWith(before, "SetTeam Dan"), 0, "the launch roster does not know Dan")
    T.eq(#linesWith(after, "SetTeam Dan 2"), 1)
    T.eq(#linesWith(after, "print gc-conquest: seat Dan side=a team=2 ok=true"), 1)
end)

T.test("scenario: a dial link carries battle chat to the master and the chat text never reaches the log", function()
    local trace = run("chat_link")
    T.ok(#linesWith(trace, "socket connect 127.0.0.1:4300") == 1, "the plugin dials the link port")
    local sent = {}
    for _, line in ipairs(linesWith(trace, "socket send ")) do
        if not string.find(line, "socket send POST ", 1, true) then
            for json in string.gmatch(string.sub(line, #"socket send " + 1), "[^\n]+") do
                sent[#sent + 1] = JsonDecode.decode(json)
            end
        end
    end
    T.ok(#linesWith(trace, "print GC_EVENT {\"durationSeconds\"") == 1, "leaving for the front end mid-match reports an abort")
    T.eq(sent, {
        { t = "hello", matchKey = "match:endor:ground:1:0", secret = "s3cret" },
        { t = "said", channel = "all", team = 1, persona = "Ada", userId = "42", text = "gg everyone" },
    })
    for _, line in ipairs(linesWith(trace, "print ")) do
        T.ok(not string.find(line, "gg everyone", 1, true), "chat text was printed: " .. line)
    end
    T.eq(trace[#trace], "socket close", "the front end closes the link")
end)

T.test("scenario: preround lowers MinPlayersToStart and Whiteshark.LobbyThreshold to 2 across modes", function()
    local trace = run("preround_two_players")
    T.ok(#linesWith(trace, "Execute Whiteshark.LobbyThreshold 2") >= 1)
    T.ok(#linesWith(trace, "Execute Whiteshark.MaxTeamSizeDifference -1") >= 1)
    T.ok(#linesWith(trace, "print gc-conquest: preround online/gamesettingscontainer threshold=2 patched=4") == 1)
    T.ok(#linesWith(trace, "print gc-conquest: preround gameplay/gamemodes/shared/pf_gamemode_controller threshold=2 patched=2") == 1)
    T.ok(#linesWith(trace, "preround values=2,2,2,2") == 1)
end)
