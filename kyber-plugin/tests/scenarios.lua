-- Scripted match scenarios that drive the plugin through the fake Kyber globals.

local Scenarios = {}

-- Folder holding this file, so fixtures load the same from run.lua and trace_plugin.lua.
local TESTS_DIR = string.match(debug.getinfo(1, "S").source, "^@(.*)[/\\][^/\\]*$") or "."

-- Builds the base match config the scenarios start from.
local function baseConfig()
    return {
        schemaVersion = 1,
        secret = "s3cret",
        ingestPort = 4100,
        matchKey = "match:endor:ground:1:0",
        stage = "ground",
        teams = { ["1"] = "a", ["2"] = "b" },
        fallbackKit = { a = "Kit_A_Fallback", b = nil },
        budget = {
            a = { death = 2, vader = 1, atst = 0 },
            b = { trooper = 3, luke = 1 },
        },
        players = {
            { playerID = "0", name = "Ada", side = "a", kyberUserId = "42" },
            { playerID = "1", name = "Bob", side = "b" },
            { playerID = "2", name = "Cal", side = "a" },
        },
        units = {
            {
                itemId = "death",
                factionId = "empire",
                shopName = "Death Trooper",
                assetNames = { "Kits/Death", "Kits/Death-AP", "Kits/Bad|Pipe" },
                verified = true,
                side = "a",
                category = "reinforcements",
            },
            { itemId = "vader", factionId = "empire", shopName = "Vader", assetNames = { "Kits/Vader" }, verified = true, side = "a", category = "heroes" },
            { itemId = "atst", factionId = "empire", shopName = "AT-ST", assetNames = { "Kits/ATST" }, verified = true, side = "a", category = "vehicles" },
            { itemId = "trooper", factionId = "rebels", shopName = "Trooper", assetNames = { "Kits/Trooper" }, verified = true, side = "b", category = "reinforcements" },
            { itemId = "luke", factionId = "rebels", shopName = "Luke", assetNames = { "Kits/Luke" }, verified = true, side = "b", category = "heroes" },
            { itemId = "unverified", factionId = "rebels", shopName = "Ghost", assetNames = {}, verified = false, side = "b", category = "reinforcements" },
            { itemId = "__locked:clones:arc", factionId = "clones", shopName = "ARC", assetNames = { "Kits/Arc" }, verified = true, category = "vehicles" },
        },
        revokedUnlocks = { a = { 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14 }, b = {}, any = { 7 } },
        starLevels = { a = 2, b = 1 },
        progressionTiers = {
            a = { gunTier = 2, attachmentTier = 1, cardRank = 3 },
            b = { gunTier = 0, attachmentTier = 0, cardRank = 0 },
        },
        allowAiReinforcements = false,
        botFillTeams = true,
        botFillCapacity = false,
        botAimNoiseScale = 6,
        maxPlayers = 20,
        spawnModes = { reinforcement = "count", vehicle = "unlock", hero = "count" },
    }
end
Scenarios.baseConfig = baseConfig

-- Builds a kit object the way Kyber exposes activeKit.
local function kit(name, typeName)
    return { Name = name, typeInfo = { name = typeName or "SoldierKit" } }
end

-- Advances simulation time in fixed steps.
local function tick(env, seconds, step)
    step = step or 0.5
    local elapsed = 0
    while elapsed < seconds do
        env:fire("Server:UpdatePre", step)
        elapsed = elapsed + step
    end
end

-- A full ground match: joins, counted spawns, exhaustion swap, kills, resends, match end, then a second level.
function Scenarios.full_match(env, files)
    local config = baseConfig()
    files["gc-config"] = function()
        return config
    end
    local ada = env:addPlayer({ name = "Ada", playerId = 42, team = 1, isBot = false, isAlive = false, isLocal = true, battlepoints = 0, score = 0, kills = 0, assists = 0, deaths = 0, afkTime = 0, activeKit = kit("Kits/Death") })
    local bob = env:addPlayer({ name = "Bob", playerId = 7, team = 2, isBot = false, isAlive = false, battlepoints = 200000, score = 0, kills = 0, assists = 0, deaths = 0, afkTime = 1.5, activeKit = kit("", "TrooperKitType") })
    local bot = env:addPlayer({ name = "Bot1", playerId = 900, team = 1, isBot = true, isAlive = false, score = 10, kills = 1, activeKit = kit("Kits/Vader") })
    env.load()
    env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
    env:fire("ServerPlayer:Joined", ada)
    env:fire("ServerPlayer:Joined", bob)
    env:fire("ServerPlayer:Joined", bot)
    tick(env, 5)
    ada.isAlive = true
    env:fire("ServerPlayer:Spawned", ada)
    tick(env, 2)
    ada.isAlive = false
    ada.deaths = 1
    bob.kills = 1
    bob.score = 150
    env:fire("ServerPlayer:Killed", ada, bob, "DC15")
    local cal = env:addPlayer({ name = "Cal", playerId = 43, team = 1, isBot = false, isAlive = false, score = 5, kills = 0, assists = 2, deaths = 0, activeKit = kit("Kits/Death-AP") })
    env:fire("ServerPlayer:Joined", cal)
    ada.isAlive = true
    env:fire("ServerPlayer:Spawned", ada)
    bob.isAlive = true
    env:fire("ServerPlayer:Spawned", bob)
    bot.isAlive = true
    env:fire("ServerPlayer:Spawned", bot)
    env:fire("ServerPlayer:Killed", bot, ada, nil)
    ada.score = 150
    ada.kills = 1
    tick(env, 60)
    bob.team = 1
    tick(env, 3)
    bob.team = 2
    env:fire("ServerPlayer:Disconnect", bob)
    env:removePlayer(bob)
    tick(env, 1)
    env:fire("Level:Complete")
    tick(env, 3)
    env:fire("Level:Complete")
    env:fire("Level:Loaded", "Levels/FrontEnd/FrontEnd", "")
    tick(env, 1)
    env:fire("ServerPlayer:Spawned", ada)
    config = baseConfig()
    config.budget = { a = { death = 5 }, b = {} }
    config.secret = "other"
    config.ingestPort = 4200
    config.starLevels = nil
    config.revokedUnlocks = nil
    config.progressionTiers = nil
    env:fire("Level:Loaded", "Levels/MP/Hoth/Hoth", "Mode5")
    tick(env, 3)
    env:fire("Level:Complete")
    tick(env, 2)
end

-- Singleplayer shape: Ada alone on a with a bot teammate, the AI's bot on b; both bots spawn, die, and the level ends.
function Scenarios.bot_pools(env, files)
    local config = baseConfig()
    config.players = { { playerID = "0", name = "Ada", side = "a", kyberUserId = "42" } }
    config.allowAiReinforcements = true
    files["gc-config"] = function()
        return config
    end
    local ada = env:addPlayer({ name = "Ada", playerId = 42, team = 1, isBot = false, isAlive = false, isLocal = true, activeKit = kit("Kits/Death") })
    local mate = env:addPlayer({ name = "BotA", playerId = 900, team = 1, isBot = true, isAlive = false, activeKit = kit("Kits/Death") })
    local foe = env:addPlayer({ name = "BotB", playerId = 901, team = 2, isBot = true, isAlive = false, activeKit = kit("Kits/Trooper") })
    env.load()
    env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
    env:fire("ServerPlayer:Joined", ada)
    env:fire("ServerPlayer:Joined", mate)
    env:fire("ServerPlayer:Joined", foe)
    tick(env, 2)
    mate.isAlive = true
    env:fire("ServerPlayer:Spawned", mate)
    foe.isAlive = true
    env:fire("ServerPlayer:Spawned", foe)
    env:fire("ServerPlayer:Killed", mate, foe, nil)
    env:fire("ServerPlayer:Killed", foe, mate, nil)
    tick(env, 2)
    env:fire("Level:Complete")
    tick(env, 2)
end

-- Heroes held to the round's end: Ada's Vader dies and is spent; Bob's Luke is alive when the level completes and is kept.
function Scenarios.hero_survives_round(env, files)
    local config = baseConfig()
    config.budget = { a = { vader = 1 }, b = { luke = 1 } }
    files["gc-config"] = function()
        return config
    end
    local ada = env:addPlayer({ name = "Ada", playerId = 42, team = 1, isBot = false, isAlive = false, isLocal = true, activeKit = kit("Kits/Vader") })
    local bob = env:addPlayer({ name = "Bob", playerId = 7, team = 2, isBot = false, isAlive = false, activeKit = kit("Kits/Luke") })
    env.load()
    env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
    env:fire("ServerPlayer:Joined", ada)
    env:fire("ServerPlayer:Joined", bob)
    tick(env, 2)
    ada.isAlive = true
    env:fire("ServerPlayer:Spawned", ada)
    bob.isAlive = true
    env:fire("ServerPlayer:Spawned", bob)
    tick(env, 2)
    ada.isAlive = false
    env:fire("ServerPlayer:Killed", ada, bob, nil)
    tick(env, 2)
    env:fire("Level:Complete")
    tick(env, 2)
end

-- A held lobby with dev knobs: hold, forced team, forced zero, fake humans, live overrides, IOI, and a tie.
function Scenarios.hold_and_dev_knobs(env, files)
    local config = baseConfig()
    config.holdForPlayers = 5
    config.botFillTeams = false
    config.botFillCapacity = true
    config.allowAiReinforcements = true
    files["gc-config"] = function()
        return config
    end
    local live = { holdForPlayers = 2, maxPlayers = 70 }
    files["gc-live"] = function()
        return live
    end
    env.envVars.GC_FORCE_TEAM = "2"
    env.envVars.GC_FORCE_ZERO = "trooper"
    env.envVars.GC_FAKE_HUMANS = "1"
    env.envVars.GC_UNLOCK_PROBE = "1"
    env.envVars.GC_MAX_PLAYERS = "30"
    env.ioiLoaded = true
    env.socketFails = true
    local ada = env:addPlayer({ name = "Ada", playerId = 42, team = 1, isBot = false, isAlive = false, battlepoints = 10, activeKit = kit("Kits/Trooper") })
    env.load()
    env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
    env:fire("ServerPlayer:Joined", ada)
    tick(env, 4)
    live.holdForPlayers = 3
    tick(env, 2)
    local eve = env:addPlayer({ name = "Eve", playerId = 50, team = 2, isBot = false, isAlive = false, activeKit = kit("Kits/Luke") })
    env:fire("ServerPlayer:Joined", eve)
    live.holdForPlayers = nil
    live.fakeHumans = 0
    tick(env, 4)
    local bot = env:addPlayer({ name = "Bot2", playerId = 901, team = 2, isBot = true, isAlive = true, activeKit = kit("Kits/Luke") })
    env:fire("ServerPlayer:Spawned", bot)
    eve.isAlive = true
    env:fire("ServerPlayer:Spawned", eve)
    ada.isAlive = true
    env:fire("ServerPlayer:Spawned", ada)
    tick(env, 25)
    env:fire("Level:Complete")
    tick(env, 10)
end

-- No config on disk: the plugin idles, then a failed reload, then status 500 retries until the body drops.
function Scenarios.no_config_then_retry(env, files)
    env.httpReply = "HTTP/1.1 500 Internal Server Error\r\n\r\n"
    env.load()
    local ada = env:addPlayer({ name = "Ada", playerId = 42, team = 1, isBot = false, activeKit = kit("Kits/Death") })
    env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
    env:fire("ServerPlayer:Joined", ada)
    env:fire("ServerPlayer:Spawned", ada)
    tick(env, 1)
    local config = baseConfig()
    config.secret = ""
    config.fallbackKit = {}
    config.teams = { ["1"] = "b", ["2"] = "x" }
    files["gc-config"] = function()
        return config
    end
    env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
    tick(env, 2)
    env:fire("Level:Complete")
    tick(env, 1)
    config = baseConfig()
    config.budget = { a = {}, b = {} }
    env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
    env:fire("ServerPlayer:Spawned", ada)
    tick(env, 1)
    env:fire("Level:Complete")
    tick(env, 600, 1)
end

-- Unverified units only, a failing fallback swap, and a hostile kit name.
function Scenarios.edge_units(env, files)
    local config = baseConfig()
    config.units = {
        { itemId = "death", factionId = "empire", shopName = "Death", assetNames = { "Kits/Death" }, verified = true, side = "a", category = "reinforcements" },
        { itemId = "ghost", factionId = "empire", shopName = "Ghost", assetNames = { string.rep("K", 200) }, verified = true, side = "a", category = "heroes" },
    }
    for index = 1, 12 do
        config.units[#config.units + 1] = { itemId = "long" .. index, factionId = "empire", shopName = "Long", assetNames = { "Gameplay/Kits/Specials/Long/Kit_Special_LongName_" .. index }, verified = true, category = "vehicles" }
        config.budget.a["long" .. index] = index % 3
    end
    config.budget.a.death = 1
    config.budget.a.ghost = 2
    config.stage = "weird"
    config.spawnModes = { vehicle = "unlock" }
    files["gc-config"] = function()
        return config
    end
    env.failCustomization = true
    local ada = env:addPlayer({ name = "Ada", playerId = 42, team = 1, isBot = false, isAlive = false, activeKit = kit("kits/DEATH") })
    local cal = env:addPlayer({ name = "Cal", team = 1, isBot = false, isAlive = false, activeKit = kit("Kits/Death") })
    env.load()
    env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
    env:fire("ServerPlayer:Joined", ada)
    env:fire("ServerPlayer:Joined", cal)
    ada.isAlive = true
    env:fire("ServerPlayer:Spawned", ada)
    tick(env, 3)
    ada.activeKit = { typeInfo = { name = "" } }
    env:fire("ServerPlayer:Spawned", ada)
    ada.activeKit = setmetatable({}, { __index = function() error("boom") end })
    env:fire("ServerPlayer:Spawned", ada)
    env:fire("Level:Complete")
    tick(env, 3)
end

-- The sample gc-config.lua in tests/fixtures (real kit paths, 20 units, no real secret): long GCR1 lists split across lines.
function Scenarios.sample_config(env, files)
    files["gc-config"] = function()
        local config = dofile(TESTS_DIR .. "/fixtures/sample-gc-config.lua")
        for side, row in pairs(config.budget) do
            local count = 1
            for itemId in pairs(row) do
                row[itemId] = count % 4
                count = count + 1
            end
            config.budget[side] = row
        end
        config.spawnModes = { reinforcement = "count", vehicle = "unlock", hero = "unlock" }
        return config
    end
    local ada = env:addPlayer({ name = "HostE2E", playerId = 1, team = 1, isBot = false, isAlive = false, isLocal = true, activeKit = kit("Gameplay/Kits/Specials/DeathTrooper/Kit_Special_DeathTrooper") })
    local guest = env:addPlayer({ name = "GuestE2E", playerId = 2, team = 2, isBot = false, isAlive = false, activeKit = kit("gameplay/kits/hero/luke/kit_hero_luke") })
    env.load()
    env:fire("Level:Loaded", "Levels/MP/Naboo/Naboo", "Mode1")
    env:fire("ServerPlayer:Joined", ada)
    env:fire("ServerPlayer:Joined", guest)
    tick(env, 3)
    for _ = 1, 4 do
        env:fire("ServerPlayer:Spawned", ada)
        env:fire("ServerPlayer:Killed", ada, guest, "E11")
        env:fire("ServerPlayer:Spawned", guest)
    end
    tick(env, 31)
    env:fire("Level:Complete")
    tick(env, 2)
end

-- A config with a dial link: the plugin dials the master and relays one all-chat line, then the level ends.
function Scenarios.chat_link(env, files)
    files["gc-config"] = function()
        local config = baseConfig()
        config.link = { mode = "dial", port = 4300 }
        return config
    end
    local ada = env:addPlayer({ name = "Ada", playerId = 42, team = 1, isBot = false })
    env.load()
    env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
    env:fire("ServerPlayer:Joined", ada)
    env:fire("ServerPlayer:SendMessage", ada, "gg everyone", 0)
    tick(env, 2)
    env:fire("Level:Loaded", "Levels/FrontEnd/FrontEnd", "")
end

-- Side a plays team 2: roster humans on the wrong team are moved there, and moved back after the engine moves
-- them; humans outside the roster and bots stay where they are.
function Scenarios.team_seating(env, files)
    local config = baseConfig()
    config.teams = { ["1"] = "b", ["2"] = "a" }
    files["gc-config"] = function()
        return config
    end
    local ada = env:addPlayer({ name = "Ada", playerId = 42, team = 1, isBot = false, isAlive = false, activeKit = kit("Kits/Death") })
    local bob = env:addPlayer({ name = "Bob", playerId = 7, team = 0, isBot = false, isAlive = false, activeKit = kit("Kits/Trooper") })
    local zed = env:addPlayer({ name = "Zed", playerId = 99, team = 2, isBot = false, isAlive = false, activeKit = kit("Kits/Trooper") })
    local bot = env:addPlayer({ name = "Bot1", playerId = 900, team = 1, isBot = true, isAlive = false, activeKit = kit("Kits/Vader") })
    env.load()
    env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
    env:fire("ServerPlayer:Joined", ada)
    env:fire("ServerPlayer:Joined", bob)
    env:fire("ServerPlayer:Joined", zed)
    env:fire("ServerPlayer:Joined", bot)
    tick(env, 3)
    bob.team = 2
    tick(env, 3)
end

-- Dan joins mid-battle, unknown to the launch roster, so he stays put; the master's roster update over the
-- link names him on side a (team 2), and he is seated there.
function Scenarios.late_joiner_seating(env, files)
    local config = baseConfig()
    config.teams = { ["1"] = "b", ["2"] = "a" }
    config.link = { mode = "dial", port = 4300 }
    files["gc-config"] = function()
        return config
    end
    local dan = env:addPlayer({ name = "Dan", playerId = 55, team = 1, isBot = false, isAlive = false, activeKit = kit("Kits/Trooper") })
    env.load()
    env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
    env:fire("ServerPlayer:Joined", dan)
    tick(env, 2)
    env:record("-- roster update")
    env.inbound = { '{"t":"roster","players":[{"playerID":"0","name":"Ada","side":"a"},{"playerID":"3","name":"Dan","side":"a"}]}\n' }
    tick(env, 2)
end

-- Joins before anyone spawns: Twin shares the listen host's account (so Kyber reports it local too) and is seated from
-- the roster at join; Eve is not on the roster and has no team until the engine places her a second later.
function Scenarios.joins_before_spawn(env, files)
    local config = baseConfig()
    files["gc-config"] = function()
        return config
    end
    local ada = env:addPlayer({ name = "Ada", playerId = 42, team = 1, isBot = false, isAlive = false, isLocal = true, activeKit = kit("Kits/Death") })
    env.load()
    env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
    env:fire("ServerPlayer:Joined", ada)
    tick(env, 3)
    local twin = env:addPlayer({ name = "Twin", playerId = 42, team = 0, isBot = false, isAlive = false, isLocal = true, activeKit = kit("Kits/Death") })
    env:fire("ServerPlayer:Joined", twin)
    local eve = env:addPlayer({ name = "Eve", playerId = 77, team = 0, isBot = false, isAlive = false, activeKit = kit("Kits/Death") })
    env:fire("ServerPlayer:Joined", eve)
    tick(env, 3)
    env:record("-- engine places Eve")
    eve.team = 1
    tick(env, 2.5)
end

-- Two battles on one server: Bob stays connected when the host's server changes level for the next battle, so
-- Kyber fires no ServerPlayer:Joined for him there.
function Scenarios.stays_across_level_change(env, files)
    local config = baseConfig()
    files["gc-config"] = function()
        return config
    end
    local ada = env:addPlayer({ name = "Ada", playerId = 42, team = 1, isBot = false, isAlive = false, isLocal = true, activeKit = kit("Kits/Death") })
    local bob = env:addPlayer({ name = "Bob", playerId = 55, team = 2, isBot = false, isAlive = false, activeKit = kit("Kits/Trooper") })
    env.load()
    env:fire("Level:Loaded", "Levels/MP/Endor/Endor", "Mode1")
    env:fire("ServerPlayer:Joined", ada)
    env:fire("ServerPlayer:Joined", bob)
    tick(env, 3)
    env:fire("Level:Complete", 1)
    tick(env, 3)
    local next = baseConfig()
    next.matchKey = "match:hoth:ground:2:0"
    next.teams = { ["1"] = "b", ["2"] = "a" }
    config = next
    env:record("-- next battle")
    env:fire("Level:Loaded", "Levels/MP/Hoth/Hoth", "Mode1")
    tick(env, 0.5)
end

-- Fires Server:Init, Level:Loaded, and PartitionLoaded for Online/GameSettingsContainer and PF_GameMode_Controller.
function Scenarios.preround_two_players(env, files)
    local config = baseConfig()
    files["gc-config"] = function()
        return config
    end
    local sup = { SettingName = "GameMode_CapitalSupremacy_MinPlayersToStart", DefaultValue = "20", GameSettings = {} }
    local ga = { SettingName = "GameMode_PlanetaryBattles_MinPlayersToStart", DefaultValue = "20", GameSettings = {} }
    local strike = { SettingName = "GameMode_Strike_MinPlayersToStart", DefaultValue = "4", GameSettings = {} }
    local space = { SettingName = "GameMode_SpaceBattles_MinPlayersToStart", DefaultValue = "10", GameSettings = {} }
    local container = { SettingName = "Root", GameSettings = { sup, ga, strike, space } }
    local controller = {
        Objects = {
            { GameSetting = sup, Is = function(_, t) return t == "GameSettingsEntityData" end },
            { GameSetting = ga, Is = function(_, t) return t == "GameSettingsEntityData" end },
        },
    }
    env.load()
    env:fire("Server:Init")
    env:fire("ResourceManager:PartitionLoaded", "Online/GameSettingsContainer", container)
    env:fire("Level:Loaded", "Levels/MP/Yavin_01/Yavin_01", "Mode1")
    env:fire("ResourceManager:PartitionLoaded", "Gameplay/GameModes/Shared/PF_GameMode_Controller", controller)
    env:record("preround values=" .. sup.DefaultValue .. "," .. ga.DefaultValue .. "," .. strike.DefaultValue .. "," .. space.DefaultValue)
end

return Scenarios
