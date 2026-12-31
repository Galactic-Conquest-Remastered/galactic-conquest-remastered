-- Pushes the per-team AI rules to Kyber.dll: bot aim and spawn chance, IOI progression limits, reinforcement and hero
-- allowance, fallbacks, kit quotas, and bot alive limits.

local BotAim = require("gc/bot_aim")
local Lobby = require("gc/lobby")
local MatchConfig = require("gc/match_config")

local AiPolicy = {}

-- Seconds after a level loads during which roster sides count as humans who have not joined yet.
AiPolicy.JOIN_GRACE_SECONDS = 20

-- Bot spawn chance for reinforcements: one roll in two when the limits and battle points allow one.
AiPolicy.SPECIAL_SPAWN_PROBABILITY = { singleplayer = 0.5, multiplayer = 0.5 }

-- Bot hero spawn chance, always tried as the game reads 0 on its own (checked 2026-12-13): in singleplayer, and in
-- multiplayer only when a side's bots own a hero for good. Stock and caps decide who may take one.
AiPolicy.HERO_SPAWN_PROBABILITY = 1

-- Bot heroes alive at once on a team that has players; a team with none keeps the game's own caps.
AiPolicy.BOT_HEROES_BESIDE_PLAYERS = 1

-- Stock sent to the DLL for a unit that has no stock row and no known alive cap: it keeps only kits with a count.
AiPolicy.UNLIMITED_STOCK = 999

-- Percent of a hero's battle-point price the AI side's bots pay in singleplayer (user 2026-12-13: half).
AiPolicy.AI_HERO_PRICE_PERCENT = 50

-- True when the IOI mod is loaded in this server process.
function AiPolicy.isIoiLoaded()
    if Console == nil or Console.IsIoiLoaded == nil then
        return false
    end
    local ok, loaded = pcall(Console.IsIoiLoaded)
    return ok and loaded == true
end

-- Stable string signature of a kit-quota map for change detection.
local function quotaSignature(quotas)
    local keys = {}
    for key in pairs(quotas) do
        keys[#keys + 1] = key
    end
    table.sort(keys)
    local parts = {}
    for _, key in ipairs(keys) do
        parts[#parts + 1] = key .. "=" .. tostring(quotas[key])
    end
    return table.concat(parts, ";")
end

-- Sends one team's live kit quotas (kit name -> remaining spawnable count) to the AI hook, clamped by both the
-- ledger its bots spend and the simultaneous per-kit / per-team alive caps. Skips unchanged pushes unless `force`.
function AiPolicy.pushKitQuotas(match, teamId, force)
    if Console == nil or Console.SetTeamKitQuotas == nil then
        return
    end
    local side = match.config:sideForTeam(teamId)
    if side == nil or match.config:units() == nil then
        return
    end
    local ledger = match:spendingLedger(side, true)
    local quotas = {}
    for _, unit in ipairs(match.config:sideUnits(side)) do
        local left = ledger:left(side, unit.itemId)
        local locked = MatchConfig.isLockedUnitId(unit.itemId)
        local clamped = type(left) == "number" and math.max(0, math.floor(left)) or nil
        if match.botLimits ~= nil then
            local slots = match.botLimits:spawnSlots(teamId, unit)
            if slots ~= nil then
                clamped = clamped == nil and slots or math.min(clamped, slots)
            end
        end
        if locked then
            clamped = 0
        elseif clamped == nil and left == nil then
            clamped = AiPolicy.UNLIMITED_STOCK
        end
        if clamped ~= nil then
            for _, asset in ipairs(unit.assetNames) do
                if type(asset) == "string" and asset ~= "" then
                    quotas[asset] = clamped
                end
            end
        end
    end
    local sig = quotaSignature(quotas)
    match.lastQuotaSig = match.lastQuotaSig or {}
    if not force and match.lastQuotaSig[teamId] == sig then
        return
    end
    match.lastQuotaSig[teamId] = sig
    pcall(function()
        Console.SetTeamKitQuotas(teamId, quotas)
    end)
end

-- Sends one team's bot alive limits, with the reinforcement and hero allowance and the AI side's hero price the last
-- policy push decided.
function AiPolicy.pushBotLimits(match, teamId, force)
    local allowed = match.botAllowed or {}
    local heroCaps = match.botHeroCaps or {}
    local aiSide = match.aiOnlyTeams or {}
    local heroPrice = aiSide[teamId] == true and AiPolicy.AI_HERO_PRICE_PERCENT or nil
    match.botLimits:push(match, teamId, allowed[teamId] ~= false, heroCaps[teamId], force, heroPrice)
end

-- True when some side's bots own a hero for good: an unlocked hero has no stock row.
local function botHeroesUnlocked(match)
    for teamId = 1, 2 do
        local side = match.config:sideForTeam(teamId)
        if side ~= nil then
            local ledger = match:spendingLedger(side, true)
            for _, unit in ipairs(match.config:sideUnits(side)) do
                if unit.category == "heroes" and not MatchConfig.isLockedUnitId(unit.itemId) and ledger:left(side, unit.itemId) == nil then
                    return true
                end
            end
        end
    end
    return false
end

-- Sets the campaign's shared bot aim (0 never misses, 5 is the unmodded game); gc/bot_aim keeps the teams apart.
local function applyAim(match)
    local shared = BotAim.shared(match.config)
    if shared ~= nil then
        pcall(Console.Execute, "AutoPlayers.AimNoiseScale " .. tostring(shared))
    end
end

-- Sets the campaign's bot aim, the bot reinforcement spawn chance, and the hero spawn chance when bots may play heroes.
local function applyBotTuning(match, active)
    if not active or Console == nil or Console.Execute == nil then
        return
    end
    applyAim(match)
    local mode = match.config:get("singleplayer") == true and "singleplayer" or "multiplayer"
    local chance = tostring(AiPolicy.SPECIAL_SPAWN_PROBABILITY[mode])
    pcall(Console.Execute, "AutoPlayers.SpecialSpawnProbability " .. chance)
    pcall(Console.Execute, "AutoPlayers.SpecialSpawnProbability_Gameplay " .. chance)
    if mode == "singleplayer" or botHeroesUnlocked(match) then
        local hero = tostring(AiPolicy.HERO_SPAWN_PROBABILITY)
        pcall(Console.Execute, "AutoPlayers.HeroSpawnProbability " .. hero)
        pcall(Console.Execute, "AutoPlayers.HeroSpawnProbability_Gameplay " .. hero)
    end
end

-- Sends per-team gun tier, attachment tier, and star card rank limits for IOI bots.
local function pushBotProgressionLimits(match, active)
    if not active or Console == nil or Console.SetBotProgressionLimits == nil then
        return
    end
    if type(match.config:get("progressionTiers")) ~= "table" then
        return
    end
    local g1, a1, r1 = match.config:progressionTiersForTeam(1)
    local g2, a2, r2 = match.config:progressionTiersForTeam(2)
    pcall(function()
        Console.SetBotProgressionLimits(g1, a1, r1, g2, a2, r2)
    end)
end

-- Pushes the AI rules; teams without humans always allow bot reinforcements, mixed teams follow the setting, and a
-- team with humans has at most one bot hero alive. reset also re-sends the fallback kits and both teams'
-- kit quotas; every push refreshes the bot alive limits.
function AiPolicy.push(match, active, reset)
    applyBotTuning(match, active)
    pushBotProgressionLimits(match, active)
    -- With the shop off the config has no units. Enabling Kyber's bot policy then would leave bots no reinforcements
    -- or heroes, as it keeps only kits with a known count.
    if not active or Console == nil or Console.SetBotReinforcements == nil or #(match.config:units() or {}) == 0 then
        return
    end
    local config = match.config
    local _, _, humans1, humans2 = Lobby.countRoster()
    local grace = match.duration < AiPolicy.JOIN_GRACE_SECONDS
    local team1HasHumans = humans1 > 0 or (grace and config:hasRosterOnSide(config:sideForTeam(1)))
    local team2HasHumans = humans2 > 0 or (grace and config:hasRosterOnSide(config:sideForTeam(2)))
    local settingAllow = config:get("allowAiReinforcements") == true
    local singleplayer = config:get("singleplayer") == true
    match.botAllowed = { (not team1HasHumans) or settingAllow, (not team2HasHumans) or settingAllow }
    -- In a hero-only battle every bot needs a hero, so none are capped.
    local beside = AiPolicy.BOT_HEROES_BESIDE_PLAYERS
    if config:get("heroesOnly") == true then
        beside = nil
    end
    match.botHeroCaps = { team1HasHumans and beside or nil, team2HasHumans and beside or nil }
    match.aiOnlyTeams = { singleplayer and not team1HasHumans, singleplayer and not team2HasHumans }
    pcall(function()
        Console.SetBotReinforcements(match.botAllowed[1], match.botAllowed[2], reset == true)
    end)
    if reset == true then
        if Console.SetTeamFallbackKits ~= nil then
            local k1, k2 = config:fallbackKitsByTeam()
            pcall(function()
                Console.SetTeamFallbackKits(k1, k2)
            end)
        end
    end
    match.botLimits:refresh()
    match.botLimits:reconcile()
    AiPolicy.pushKitQuotas(match, 1, reset == true)
    AiPolicy.pushKitQuotas(match, 2, reset == true)
    AiPolicy.pushBotLimits(match, 1, reset == true)
    AiPolicy.pushBotLimits(match, 2, reset == true)
end

return AiPolicy
