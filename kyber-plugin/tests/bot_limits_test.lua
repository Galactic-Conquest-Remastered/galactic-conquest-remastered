-- Tests bot alive limits: singleplayer caps and the mode's own limits, humans counted, stock, heroes, the AI side's
-- hero price, spawn chances, and the push.

local T = require("testing")
local BotLimits = require("gc/bot_limits")
local Ledger = require("gc/ledger")
local MatchConfig = require("gc/match_config")
local Scenarios = require("scenarios")

-- A match stand-in: the config and the ledgers bots of each side spend (side a has players, side b is bots only).
local function fakeMatch(mutate)
    local raw = Scenarios.baseConfig()
    raw.players = { { playerID = "0", name = "Ada", side = "a" } }
    raw.botBudget = { a = { death = 5, vader = 0, atst = 0 }, b = {} }
    if mutate ~= nil then
        mutate(raw)
    end
    local config = MatchConfig.new(raw)
    local match = { config = config, ledger = Ledger.new(raw.budget), botLedger = Ledger.new(raw.botBudget) }
    match.spendingLedger = function(self, side, isBot)
        if isBot and side == "a" then
            return self.botLedger
        end
        return self.ledger
    end
    return match, BotLimits.new(config)
end

-- The game's limits as Console.GetKitLimitations reports them: player Death Trooper 3 per kit in a group of 10, the
-- bot copy 1 per kit in a group of 2, and the bot Vader 1.
local function snapshot()
    return {
        [1] = {
            kits = {
                ["Kits/Death"] = { max = 3, price = 1500, group = 1, bot = false },
                ["Kits/Death-AP"] = { max = 1, price = 1250, group = 3, bot = true },
                ["Kits/Vader"] = { max = 1, price = 3250, group = 4, bot = true },
            },
            groups = { [1] = 10, [3] = 2, [4] = 1 },
        },
        [2] = {
            kits = { ["Kits/Luke"] = { max = 1, price = 3250, group = 2, bot = true } },
            groups = { [2] = 1 },
        },
    }
end

-- A player stand-in for the alive counter.
local function player(id, team, isBot)
    return { playerId = id, name = "p" .. id, team = team, isBot = isBot, isAlive = true }
end

T.test("bot limits: singleplayer caps come from the table, and humans alive count toward them", function()
    local match, limits = fakeMatch(function(raw)
        raw.botCaps = { perKit = 3, perTeam = 4 }
    end)
    limits.snapshot = snapshot()
    limits:onSpawn(player(1, 1, false), 1, "death", "reinforcements", false)
    local kitCaps, groupCaps = limits:caps(match, 1, true)
    T.eq(kitCaps["Kits/Death-AP"], 2, "3 per kit less the human alive as one")
    T.eq(groupCaps["Kits/Death-AP"], 3, "4 per team less the human alive as a reinforcement")
end)

T.test("bot limits: multiplayer bots fill what the mode's own player limits leave after the humans", function()
    local match, limits = fakeMatch()
    limits.snapshot = snapshot()
    limits:onSpawn(player(1, 1, false), 1, "death", "reinforcements", false)
    limits:onSpawn(player(2, 1, false), 1, "death", "reinforcements", false)
    local kitCaps, groupCaps = limits:caps(match, 1, true)
    T.eq(kitCaps["Kits/Death-AP"], 1, "3 per kit less 2 humans")
    T.eq(groupCaps["Kits/Death-AP"], 8, "10 per team less 2 humans")
end)

T.test("bot limits: bots alive plus the stock left caps a kit, and a quota of 0 closes it immediately", function()
    local match, limits = fakeMatch(function(raw)
        raw.botCaps = { perKit = 5, perTeam = 9 }
        raw.botBudget.a.death = 2
    end)
    limits.snapshot = snapshot()
    limits:onSpawn(player(7, 1, true), 1, "death", "reinforcements", true)
    match.botLedger:consume("a", "death")
    local kitCaps = limits:caps(match, 1, true)
    T.eq(kitCaps["Kits/Death-AP"], 2, "1 alive plus 1 stock left allows one more spawn")
    limits:onSpawn(player(8, 1, true), 1, "death", "reinforcements", true)
    match.botLedger:consume("a", "death")
    T.eq(limits:caps(match, 1, true)["Kits/Death-AP"], 0, "quota of 0 closes new spawns immediately")
    limits:onGone(player(7, 1, true))
    limits:onGone(player(8, 1, true))
    T.eq(limits:caps(match, 1, true)["Kits/Death-AP"], 0)
end)

T.test("bot limits: vehicles fill the mode's own vehicle limits less the humans in them, even in singleplayer", function()
    local match, limits = fakeMatch(function(raw)
        raw.botCaps = { perKit = 3, perTeam = 4 }
        raw.botBudget.a.atst = 5
        raw.units[3].assetNames = { "Kits/ATST", "Kits/ATST-AP" }
    end)
    local snap = snapshot()
    snap[1].kits["Kits/ATST"] = { max = 2, price = 800, group = 5, bot = false }
    snap[1].kits["Kits/ATST-AP"] = { max = 1, price = 800, group = 6, bot = true }
    snap[1].groups[5] = 4
    snap[1].groups[6] = 2
    limits.snapshot = snap
    limits:onSpawn(player(1, 1, false), 1, "atst", "vehicles", false)
    local kitCaps, groupCaps = limits:caps(match, 1, true)
    T.eq(kitCaps["Kits/ATST-AP"], 1, "2 per kit less the human driving one")
    T.eq(groupCaps["Kits/ATST-AP"], 3, "4 per team less the human in a vehicle")
    T.eq(groupCaps["Kits/Death-AP"], 4, "a human in a vehicle does not count toward reinforcements")
    T.eq(limits:caps(match, 1, false)["Kits/ATST-AP"], 0, "closed when bots there may not reinforce")
end)

T.test("bot limits: a team whose bots may not reinforce or play heroes gets caps of 0", function()
    local match, limits = fakeMatch(function(raw)
        raw.botCaps = { perKit = 3, perTeam = 4 }
        raw.botBudget.a.vader = 2
    end)
    limits.snapshot = snapshot()
    local kitCaps = limits:caps(match, 1, false, 0)
    T.eq(kitCaps["Kits/Death-AP"], 0)
    T.eq(kitCaps["Kits/Vader"], 0)
end)

T.test("bot limits: heroes keep the game's own bot cap within the stock of a side with no players", function()
    local match, limits = fakeMatch()
    limits.snapshot = snapshot()
    T.eq(limits:caps(match, 2, true)["Kits/Luke"], 1, "game cap 1, stock 1")
    match.ledger:consume("b", "luke")
    T.eq(limits:caps(match, 2, true)["Kits/Luke"], 0, "stock used up")
end)

T.test("bot limits: a push sends the caps once and again only when they change", function()
    local savedConsole, savedPrint = Console, print
    local calls = {}
    Console = {
        SetBotLimits = function(team, kitCaps, groupCaps)
            calls[#calls + 1] = { team = team, kit = kitCaps["Kits/Death-AP"], group = groupCaps["Kits/Death-AP"] }
        end,
    }
    print = function() end
    local ok, err = pcall(function()
        local match, limits = fakeMatch(function(raw)
            raw.botCaps = { perKit = 3, perTeam = 4 }
        end)
        limits.snapshot = snapshot()
        limits:push(match, 1, true, nil, false)
        limits:push(match, 1, true, nil, false)
        limits:onSpawn(player(1, 1, false), 1, "death", "reinforcements", false)
        limits:push(match, 1, true, nil, false)
        T.eq(calls, { { team = 1, kit = 3, group = 4 }, { team = 1, kit = 2, group = 3 } })
    end)
    Console, print = savedConsole, savedPrint
    if not ok then
        error(err, 0)
    end
end)

T.test("bot limits: the AI side's bot heroes are priced at the requested percent, and no percent keeps the game's price", function()
    local _, limits = fakeMatch()
    T.eq(limits:heroPrices(2, 50), { ["Kits/Luke"] = 50 })
    T.eq(limits:heroPrices(1, 50), { ["Kits/Vader"] = 50 }, "heroes only, never reinforcements")
    T.eq(limits:heroPrices(2, nil), {})
end)

T.test("bot limits: a policy push asks for half-price heroes on a singleplayer team with no humans only", function()
    local AiPolicy = require("gc/ai_policy")
    local savedConsole, savedPrint = Console, print
    local prices = {}
    Console = {
        SetBotLimits = function(team, _kitCaps, _groupCaps, pricePercents)
            prices[team] = pricePercents
        end,
    }
    print = function() end
    local ok, err = pcall(function()
        local match, limits = fakeMatch()
        limits.snapshot = snapshot()
        match.botLimits = limits
        match.aiOnlyTeams = { false, true }
        AiPolicy.pushBotLimits(match, 1, true)
        AiPolicy.pushBotLimits(match, 2, true)
        T.eq(prices, { [1] = {}, [2] = { ["Kits/Luke"] = AiPolicy.AI_HERO_PRICE_PERCENT } })
        T.eq(AiPolicy.AI_HERO_PRICE_PERCENT, 50)
    end)
    Console, print = savedConsole, savedPrint
    if not ok then
        error(err, 0)
    end
end)

-- The value AiPolicy sets for AutoPlayers.<key> under a config, read from the console commands it runs (nil if unset).
local function setting(key, singleplayer, unlockedHero, aims)
    local AiPolicy = require("gc/ai_policy")
    local savedConsole = Console
    local chance = nil
    Console = {
        Execute = function(command)
            local value = string.match(command, "^AutoPlayers%." .. key .. " (.+)$")
            if value ~= nil then
                chance = value
            end
        end,
    }
    local ok, err = pcall(function()
        local match = fakeMatch(function(raw)
            raw.singleplayer = singleplayer
            for name, scale in pairs(aims or {}) do
                raw[name] = scale
            end
            if unlockedHero then
                raw.botBudget.a.vader = nil
            end
        end)
        AiPolicy.push(match, true, false)
    end)
    Console = savedConsole
    if not ok then
        error(err, 0)
    end
    return chance
end

-- The bot reinforcement spawn chance AiPolicy sets for a config.
local function spawnChance(singleplayer)
    return setting("SpecialSpawnProbability_Gameplay", singleplayer)
end

T.test("bot limits: bots take a reinforcement they can afford one roll in two in singleplayer and multiplayer", function()
    T.eq(spawnChance(true), "0.5")
    T.eq(spawnChance(false), "0.5")
end)

T.test("bot limits: bots always try a hero in singleplayer, and multiplayer keeps the game's hero chance", function()
    T.eq(setting("HeroSpawnProbability_Gameplay", true), "1")
    T.eq(setting("HeroSpawnProbability", true), "1")
    T.eq(setting("HeroSpawnProbability_Gameplay", false), nil)
end)

T.test("bot limits: multiplayer bots try a hero once a side has one unlocked for good", function()
    T.eq(setting("HeroSpawnProbability_Gameplay", false, true), "1")
    T.eq(setting("HeroSpawnProbability", false, true), "1")
end)

T.test("bot limits: a policy push sets only the shared aim, raised to the enemy's when the player's is 0", function()
    local apart = { botAimNoiseScale = 1, botAimNoiseScaleTeam1 = 5, botAimNoiseScaleTeam2 = 1 }
    T.eq(setting("AimNoiseScale", true, false, apart), "1")
    T.eq(setting("AimNoiseScaleTeam1", true, false, apart), nil)
    local perfectPlayer = { botAimNoiseScale = 0, botAimNoiseScaleTeam1 = 0, botAimNoiseScaleTeam2 = 4 }
    T.eq(setting("AimNoiseScale", true, false, perfectPlayer), "4")
    T.eq(setting("AimNoiseScale", false, false, { botAimNoiseScale = 0 }), "0")
end)

T.test("bot limits: a policy push leaves Kyber's bot policy off when the shop is off", function()
    local AiPolicy = require("gc/ai_policy")
    local savedConsole = Console
    local calls = 0
    local function count()
        calls = calls + 1
    end
    Console = { Execute = function() end, SetBotReinforcements = count, SetBotHeroesAllowed = count, SetTeamFallbackKits = count }
    local ok, err = pcall(function()
        local match = fakeMatch(function(raw)
            raw.units = nil
        end)
        AiPolicy.push(match, true, true)
    end)
    Console = savedConsole
    if not ok then
        error(err, 0)
    end
    T.eq(calls, 0)
end)

T.test("bot limits: unlocked units with no known cap stay in the bot lists, and locked rows do not", function()
    local AiPolicy = require("gc/ai_policy")
    local savedConsole = Console
    local quotas = nil
    Console = {
        SetTeamKitQuotas = function(_teamId, sent)
            quotas = sent
        end,
    }
    local ok, err = pcall(function()
        local match = fakeMatch(function(raw)
            raw.botBudget.a.death = nil
            raw.botBudget.a.vader = nil
        end)
        AiPolicy.pushKitQuotas(match, 1, true)
        T.eq(quotas["Kits/Death-AP"], AiPolicy.UNLIMITED_STOCK, "unlocked reinforcement")
        T.eq(quotas["Kits/Vader"], AiPolicy.UNLIMITED_STOCK, "unlocked hero")
        T.eq(quotas["Kits/Arc"], 0, "another faction's kit")
        T.eq(quotas["Kits/ATST"], 0, "counted and none left")
    end)
    Console = savedConsole
    if not ok then
        error(err, 0)
    end
end)

T.test("bot limits: one bot hero at a time on a team with players, by kit cap and group cap", function()
    local match, limits = fakeMatch(function(raw)
        raw.botBudget.a.vader = nil
    end)
    limits.snapshot = snapshot()
    local kitCaps, groupCaps = limits:caps(match, 1, true, 1)
    T.eq(kitCaps["Kits/Vader"], 1)
    T.eq(groupCaps["Kits/Vader"], 1, "holds two bots that pick at once")
    limits:onSpawn(player(1, 1, false), 1, "vader", "heroes", false)
    T.eq(limits:caps(match, 1, true, 1)["Kits/Vader"], 1, "a human hero does not count")
    limits:onSpawn(player(2, 1, true), 1, "vader", "heroes", true)
    T.eq(limits:caps(match, 1, true, 1)["Kits/Vader"], 0, "closed while a bot plays one")
    limits:onGone(player(2, 1, true))
    T.eq(limits:caps(match, 1, true, 1)["Kits/Vader"], 1, "open again")
    local _, gameCaps = limits:caps(match, 1, true)
    T.eq(gameCaps["Kits/Vader"], nil, "a team with no players keeps the game's caps")
end)

T.test("bot limits: the hero group cap is sent before the game's limits are read", function()
    local match, limits = fakeMatch(function(raw)
        raw.botBudget.a.vader = nil
    end)
    local _, groupCaps = limits:caps(match, 1, true, 1)
    T.eq(groupCaps["Kits/Vader"], 1)
end)

T.test("bot limits: a policy push caps bot heroes only on teams with players", function()
    local AiPolicy = require("gc/ai_policy")
    local savedConsole, savedPrint = Console, print
    Console = { Execute = function() end, SetBotReinforcements = function() end }
    print = function() end
    local ok, err = pcall(function()
        local match, limits = fakeMatch()
        match.botLimits, match.duration = limits, 0
        match.config.hasRosterOnSide = function(_, side)
            return side == "a"
        end
        AiPolicy.push(match, true, true)
        local withPlayers = match.config:sideForTeam(1) == "a" and 1 or 2
        T.eq(match.botHeroCaps[withPlayers], 1)
        T.eq(match.botHeroCaps[3 - withPlayers], nil)
    end)
    Console, print = savedConsole, savedPrint
    if not ok then
        error(err, 0)
    end
end)

T.test("bot limits: pushKitQuotas clamps by perKit and perTeam alive counts and skips unchanged pushes", function()
    local AiPolicy = require("gc/ai_policy")
    local savedConsole = Console
    local calls = {}
    Console = {
        SetTeamKitQuotas = function(teamId, quotas)
            calls[#calls + 1] = { teamId = teamId, quotas = quotas }
        end,
    }
    local ok, err = pcall(function()
        local match, limits = fakeMatch(function(raw)
            raw.botCaps = { perKit = 2, perTeam = 2 }
            raw.botBudget = { a = { death = 100, vader = 0, atst = 0 }, b = {} }
        end)
        match.botLimits = limits

        AiPolicy.pushKitQuotas(match, 1, true)
        T.eq(#calls, 1)
        T.eq(calls[1].quotas["Kits/Death-AP"], 2)

        -- Unchanged state skips redundant push.
        AiPolicy.pushKitQuotas(match, 1, false)
        T.eq(#calls, 1)

        -- Two alive holders (1 human + 1 bot) drop the quota to 0 so GCAiKit removes the kit.
        local human = player(1, 1, false)
        local bot = player(2, 1, true)
        limits:onSpawn(human, 1, "death", "reinforcements", false)
        AiPolicy.pushKitQuotas(match, 1, false)
        T.eq(#calls, 2)
        T.eq(calls[2].quotas["Kits/Death-AP"], 1)

        limits:onSpawn(bot, 1, "death", "reinforcements", true)
        AiPolicy.pushKitQuotas(match, 1, false)
        T.eq(#calls, 3)
        T.eq(calls[3].quotas["Kits/Death-AP"], 0)

        -- When the bot dies, one slot re-opens.
        limits:onGone(bot)
        AiPolicy.pushKitQuotas(match, 1, false)
        T.eq(#calls, 4)
        T.eq(calls[4].quotas["Kits/Death-AP"], 1)
    end)
    Console = savedConsole
    if not ok then
        error(err, 0)
    end
end)
