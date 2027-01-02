//! Plans one Kyber battle from the campaign: the server spec and the per-match plugin config.

use std::collections::{BTreeMap, BTreeSet};

use gc_content::{Content, Era, Faction, HERO_ONLY_MODES, KitRules, PerSide, Side, Slug};
use gc_content::ItemCategory;
use gc_domain::{BattleSize, BotCaps, Campaign, CatalogItem, Fight, LARGE_BATTLE_SIDE, Phase, Play, Settings, Stage};
use serde::{Deserialize, Serialize};

use crate::unlocks::{Progression, revoked};

/// Fewest and most players a Kyber server accepts.
const PLAYER_LIMITS: (u32, u32) = (2, 64);

/// A Kyber mod identity.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct ModRef {
    /// Mod name.
    pub name: String,
    /// Mod version.
    pub version: String,
}

/// What the battle host launches.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BattleSpec {
    /// Server browser name.
    pub server_name: String,
    /// Kyber level path.
    pub map: String,
    /// Kyber mode id.
    pub mode: String,
    /// Player cap.
    pub max_players: u32,
    /// Mods the server and every client load.
    pub mods: Vec<ModRef>,
}

/// One unit row of the plugin's reinforcement table.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UnitRow {
    /// Shop item id; `__locked:` ids are always sent at zero.
    pub item_id: String,
    /// Owning faction id (`shared` for map vehicles).
    pub faction_id: String,
    /// Shop name.
    pub shop_name: String,
    /// Kit asset paths.
    pub asset_names: Vec<String>,
    /// True when the row has kits to match.
    pub verified: bool,
    /// The side, for active factions.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub side: Option<Side>,
    /// Shop category, which picks the spawn mode.
    pub category: String,
}

/// One seated player the plugin may match to a Kyber persona.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RosterRow {
    /// Seat id.
    #[serde(rename = "playerID")]
    pub player_id: String,
    /// Persona name, else display name.
    pub name: String,
    /// Side, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side: Option<Side>,
    /// Kyber user id, if reported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kyber_user_id: Option<String>,
}

/// Unlock bits each side loses, and those both lose.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Revoked {
    /// Side `a`.
    pub a: Vec<u32>,
    /// Side `b`.
    pub b: Vec<u32>,
    /// Both sides.
    pub any: Vec<u32>,
}

/// What the campaign's shop holds back in a battle. Left out of the config when the host turned the shop off,
/// so the plugin leaves the game as it is: no spawn limits, no locked kits, no unlock or star-card changes.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShopLimits {
    /// Kit spawned when limited kits run out, per side.
    pub fallback_kit: PerSide<Option<String>>,
    /// Spawn budget per side and item.
    pub budget: PerSide<BTreeMap<String, u32>>,
    /// Bot quota per side and item: what bots on a side with humans may spawn (reinforcements only; every other
    /// item is 0).
    pub bot_budget: PerSide<BTreeMap<String, u32>>,
    /// Reinforcement table.
    pub units: Vec<UnitRow>,
    /// Gun and star-card limits.
    #[serde(flatten)]
    pub gear: GearLimits,
    /// Count or unlock mode per category.
    pub spawn_modes: gc_content::CategoryModes,
}

/// The guns, attachments and star cards a side's upgrades leave it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GearLimits {
    /// Unlock bits to revoke.
    pub revoked_unlocks: Revoked,
    /// Star card level per side (0 is common).
    pub star_levels: PerSide<u32>,
    /// Owned progression rungs per side (IOI bot limiting).
    pub progression_tiers: PerSide<Progression>,
}

/// What each Kyber team's bots aim with, 0 (never misses) upward.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TeamAim {
    /// Kyber team 1's bots.
    pub bot_aim_noise_scale_team1: u32,
    /// Kyber team 2's bots.
    pub bot_aim_noise_scale_team2: u32,
}

/// The per-match config written as `server/gc-config.lua`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[expect(clippy::struct_excessive_bools, reason = "independent plugin switches mirrored one to one into the Lua config")]
#[serde(rename_all = "camelCase")]
pub struct PluginConfig {
    /// Config schema version.
    pub schema_version: u32,
    /// Shared secret the plugin sends in `X-Gc-Secret`.
    pub secret: String,
    /// Loopback port of the result ingest.
    pub ingest_port: u16,
    /// How the plugin reaches the master's chat link.
    pub link: LinkConfig,
    /// Unguessable id of this match.
    pub match_key: String,
    /// `orbit` or `ground`.
    pub stage: &'static str,
    /// Kyber team number to side.
    pub teams: BTreeMap<&'static str, Side>,
    /// Seated players.
    pub players: Vec<RosterRow>,
    /// The shop's limits; `None` (no keys written) when the shop is off.
    #[serde(flatten)]
    pub shop: Option<ShopLimits>,
    /// Bots may reinforce teams with humans.
    pub allow_ai_reinforcements: bool,
    /// Bots fill the smaller team.
    pub bot_fill_teams: bool,
    /// Bots fill both teams to capacity.
    pub bot_fill_capacity: bool,
    /// With capacity fill: `vanilla` also lets bots even up sides that already pass the mode's size.
    pub battle_size: BattleSize,
    /// Kyber `AutoPlayers.AimNoiseScale`: the shared base, side `a`'s aim in PvP and the player side's against the AI.
    pub bot_aim_noise_scale: u32,
    /// Each team's own aim (`AimNoiseScaleTeam1` and `Team2`).
    #[serde(flatten)]
    pub team_aim: TeamAim,
    /// An AI opponent plays a side (singleplayer and co-op): bots on a team with humans never play heroes. The key
    /// keeps its older name, which the plugin reads.
    pub singleplayer: bool,
    /// Singleplayer caps on bot reinforcements alive at once, by difficulty and battle size; omitted in
    /// multiplayer, where bots may fill what the mode's own limits leave after the humans.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_caps: Option<BotCaps>,
    /// A hero-only battle: every hero is open, and the plugin puts no cap on bot heroes.
    pub heroes_only: bool,
    /// Players the bots fill toward: the mode's vanilla count or the campaign's max players.
    pub max_players: u32,
}

/// The secrets one battle runs with; the server draws them from a secure random source.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Keys {
    /// Unguessable match id.
    pub match_key: String,
    /// Ingest secret.
    pub secret: String,
}

/// How the plugin and the master connect their link.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Link {
    /// The plugin dials the master's loopback link port: the master runs beside the game.
    Dial(u16),
    /// The plugin listens on this port and the master dials in: a dedicated container that
    /// publishes the port only to its host's loopback.
    Listen(u16),
}

/// The link as the plugin config writes it: `{ mode = "dial" | "listen", port = n }`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct LinkConfig {
    mode: &'static str,
    port: u16,
}

impl From<Link> for LinkConfig {
    /// Names the mode and keeps the port.
    fn from(link: Link) -> Self {
        match link {
            Link::Dial(port) => LinkConfig { mode: "dial", port },
            Link::Listen(port) => LinkConfig { mode: "listen", port },
        }
    }
}

/// Server facts the plan needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Host {
    /// Loopback port of the result ingest.
    pub ingest_port: u16,
    /// How the plugin reaches the master's chat link.
    pub link: Link,
    /// The Kyber config's player cap, if any.
    pub max_players: Option<u32>,
}

/// What the server arms to accept this match's result.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Armed {
    /// Match id.
    pub match_key: String,
    /// Ingest secret.
    pub secret: String,
    /// Kyber team number to side.
    pub teams: BTreeMap<u32, Side>,
}

/// Everything needed to launch and score one battle.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    /// The server spec.
    pub spec: BattleSpec,
    /// The plugin config.
    pub plugin: PluginConfig,
    /// The ingest arming.
    pub armed: Armed,
    /// Campaign factions the content no longer has; their units are missing from the table.
    pub missing_factions: Vec<Slug>,
}

/// No battle is being fought.
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
#[error("no battle is being fought")]
pub struct NoBattle;

/// Plans the current battle.
///
/// # Errors
/// Returns [`NoBattle`] outside the battle phase.
pub fn plan(campaign: &Campaign, content: &Content, host: Host, keys: Keys) -> Result<Plan, NoBattle> {
    let Phase::Battle { fight, .. } = &campaign.turn().phase else {
        return Err(NoBattle);
    };
    let ids = PerSide::from_fn(|side| campaign.snapshot().factions[side].id.clone());
    let factions = PerSide::from_fn(|side| content.faction(ids[side].as_str()));
    let missing_factions =
        Side::BOTH.into_iter().filter(|side| factions[*side].is_none()).map(|side| ids[side].clone()).collect();
    let team_one = team_one_side(&ids, content, campaign.meta().settings.expanded_maps);
    let armed = Armed {
        match_key: keys.match_key.clone(),
        secret: keys.secret.clone(),
        teams: BTreeMap::from([(1, team_one), (2, team_one.opponent())]),
    };
    let plugin = plugin_config(campaign, content, fight, &factions, team_one, host, keys);
    Ok(Plan { spec: spec(campaign, content, fight, host), plugin, armed, missing_factions })
}

/// The side that plays Kyber team 1. On native maps (cross-era battles off) it is the era's light faction, as the
/// world's own teams have it. Each EraLock puts the first faction of its pair on team 1 (the light slot) and the
/// second on team 2, whatever their era; with neither, side `a` is team 1.
fn team_one_side(ids: &PerSide<Slug>, content: &Content, expanded_maps: bool) -> Side {
    let (a, b) = (ids[Side::A].as_str(), ids[Side::B].as_str());
    let light = match Era::of_matchup(a, b).filter(|_| !expanded_maps) {
        Some(era) => Some(era.factions().0),
        None => content.era_locks().for_matchup(a, b).map(|lock| lock.factions.0.as_str()),
    };
    if light == Some(b) { Side::B } else { Side::A }
}

/// The per-match plugin config for `fight`; the shop's limits only when the shop is on. With the shop off there is
/// no stock for bots to share, so bots may always take reinforcements, as in the unmodded game.
fn plugin_config(
    campaign: &Campaign,
    content: &Content,
    fight: &Fight,
    factions: &PerSide<Option<&Faction>>,
    team_one: Side,
    host: Host,
    keys: Keys,
) -> PluginConfig {
    let settings = &campaign.meta().settings;
    let ai_opponent = campaign.play() != Play::Pvp;
    let heroes_only = HERO_ONLY_MODES.contains(&fight.mode.as_str());
    PluginConfig {
        schema_version: 1,
        secret: keys.secret,
        ingest_port: host.ingest_port,
        link: LinkConfig::from(host.link),
        match_key: keys.match_key,
        stage: stage_name(fight.stage),
        teams: BTreeMap::from([("1", team_one), ("2", team_one.opponent())]),
        players: roster_rows(campaign),
        shop: settings.shop_is_on().then(|| {
            let mut shop = shop_limits(campaign, content, factions);
            if heroes_only {
                open_heroes(&mut shop);
            }
            shop
        }),
        allow_ai_reinforcements: settings.allow_ai_reinforcements || !settings.shop_is_on(),
        bot_fill_teams: settings.bot_fill_teams,
        bot_fill_capacity: settings.bot_fill_capacity,
        battle_size: settings.battle_size,
        bot_aim_noise_scale: settings.bot_aim,
        team_aim: team_aim(campaign, team_one),
        singleplayer: ai_opponent,
        bot_caps: ai_opponent.then(|| BotCaps::singleplayer(large_battle(settings, content, fight, host))),
        heroes_only,
        max_players: player_cap(fill_players(settings, content, fight), host),
    }
}

/// Shop category id of heroes.
const HEROES: &str = "heroes";

/// Lifts every hero limit: a hero with no budget row is unlimited for players and bots and is never used up, and the
/// foreign factions' locked heroes are dropped.
fn open_heroes(shop: &mut ShopLimits) {
    let heroes: BTreeSet<&str> =
        shop.units.iter().filter(|unit| unit.category == HEROES).map(|unit| unit.item_id.as_str()).collect();
    for side in Side::BOTH {
        shop.budget[side].retain(|id, _| !heroes.contains(id.as_str()));
        shop.bot_budget[side].retain(|id, _| !heroes.contains(id.as_str()));
    }
    shop.units.retain(|unit| unit.category != HEROES || unit.side.is_some());
}

/// In PvP, `botAim` for side `a`'s team and `enemyBotAim` for side `b`'s; against the AI, the enemy aim for a team the
/// AI side plays and the bot aim for a team the players play.
fn team_aim(campaign: &Campaign, team_one: Side) -> TeamAim {
    let settings = &campaign.meta().settings;
    let ai = campaign.ai_sides();
    let second = |side: Side| if campaign.play() == Play::Pvp { side == Side::B } else { ai.contains(&side) };
    let aim = |side: Side| if second(side) { settings.enemy_bot_aim } else { settings.bot_aim };
    TeamAim { bot_aim_noise_scale_team1: aim(team_one), bot_aim_noise_scale_team2: aim(team_one.opponent()) }
}

/// What the shop holds back: each side's stock, its kits and the locked foreign kits, and the unlocks and star
/// level its upgrades leave it.
fn shop_limits(campaign: &Campaign, content: &Content, factions: &PerSide<Option<&Faction>>) -> ShopLimits {
    ShopLimits {
        fallback_kit: factions.map(|_, faction| faction.and_then(|f| f.kyber.as_ref()).and_then(|k| k.fallback_kit.clone())),
        budget: PerSide::from_fn(|side| budget(campaign, side)),
        bot_budget: PerSide::from_fn(|side| bot_budget(campaign, side)),
        units: units(factions, content),
        gear: gear_limits(campaign, content),
        spawn_modes: campaign.meta().settings.gameplay.modes,
    }
}

/// The unlock bits each side's gun and star-card upgrades revoke, its star level, and its bots' progression.
fn gear_limits(campaign: &Campaign, content: &Content) -> GearLimits {
    let progression = PerSide::from_fn(|side| progression(campaign, side));
    let bot_progression = PerSide::from_fn(|side| Progression {
        card_rank: rung_of(campaign, side, "star-unlocks"),
        ..progression[side]
    });
    GearLimits {
        revoked_unlocks: revoked_unlocks(&progression, content),
        star_levels: PerSide::from_fn(|side| rung_of(campaign, side, "star-level")),
        progression_tiers: bot_progression,
    }
}

/// Players a battle is sized for: the mode's vanilla count when bots fill to a vanilla size, else max players.
fn fill_players(settings: &Settings, content: &Content, fight: &Fight) -> u32 {
    let vanilla = settings.bot_fill_capacity && settings.battle_size == BattleSize::Vanilla;
    let mode = vanilla.then(|| content.maps().max_players(&fight.mode)).flatten();
    mode.unwrap_or(settings.max_players)
}

/// True when the battle holds 20 or more players per side; smaller battles use the 8v8 bot caps.
fn large_battle(settings: &Settings, content: &Content, fight: &Fight, host: Host) -> bool {
    player_cap(fill_players(settings, content, fight), host) / 2 >= LARGE_BATTLE_SIDE
}

/// A player count within the Kyber config's cap and the limits a server accepts.
fn player_cap(players: u32, host: Host) -> u32 {
    host.max_players.map_or(players, |cap| players.min(cap)).clamp(PLAYER_LIMITS.0, PLAYER_LIMITS.1)
}

/// The plugin's name for a stage.
fn stage_name(stage: Stage) -> &'static str {
    match stage {
        Stage::Orbit => "orbit",
        Stage::Ground => "ground",
    }
}

/// Unlock bits each side loses for the rungs it does not own, and the bits both lose.
fn revoked_unlocks(progression: &PerSide<Progression>, content: &Content) -> Revoked {
    let ranks = shop_ranks(content);
    let by_side = PerSide::from_fn(|side| revoked(progression[side], &ranks, content.weapon_tiers(), content.unlock_tiers()));
    let both: BTreeSet<u32> = by_side[Side::A].iter().copied().filter(|bit| by_side[Side::B].contains(bit)).collect();
    Revoked { a: by_side[Side::A].clone(), b: by_side[Side::B].clone(), any: both.into_iter().collect() }
}

/// Server slots for both sides at the larger side's seat count when bots even the sides up, else 0.
fn even_sides_room(campaign: &Campaign, settings: &Settings) -> u32 {
    let evens = settings.bot_fill_teams || (settings.bot_fill_capacity && settings.battle_size == BattleSize::Vanilla);
    if !evens {
        return 0;
    }
    let larger = Side::BOTH.iter().map(|side| campaign.roster().members(*side).len()).max().unwrap_or(0);
    u32::try_from(larger * 2).unwrap_or(u32::MAX)
}

/// The server spec: name, battle, cap (room for every seated player, the battle size, and bots evening the
/// sides), and the campaign mods plus the era's EraLock (only with cross-era battles).
fn spec(campaign: &Campaign, content: &Content, fight: &Fight, host: Host) -> BattleSpec {
    let settings = &campaign.meta().settings;
    let where_ = campaign.snapshot().galaxy.planet(fight.planet.as_str()).map_or(fight.planet.as_str(), gc_content::Planet::name);
    let mut mods: Vec<ModRef> =
        settings.mods.iter().map(|entry| ModRef { name: entry.name.clone(), version: entry.version.clone() }).collect();
    let factions = &campaign.snapshot().factions;
    if settings.expanded_maps
        && let Some(lock) = content.era_locks().for_matchup(factions[Side::A].id.as_str(), factions[Side::B].id.as_str())
        && !mods.iter().any(|entry| entry.name == lock.name && entry.version == lock.version)
    {
        mods.push(ModRef { name: lock.name.clone(), version: lock.version.clone() });
    }
    BattleSpec {
        server_name: format!("GC {where_} {}", stage_name(fight.stage)),
        map: fight.map.clone(),
        mode: fight.mode.clone(),
        max_players: player_cap(
            settings.max_players.max(fill_players(settings, content, fight)).max(even_sides_room(campaign, settings)),
            host,
        ),
        mods,
    }
}
/// Spawn budget for one side: team stock, grants and comeback spawns; unlock-mode rows are 0 (plus comeback spawns)
/// until unlimited, which omits them.
fn budget(campaign: &Campaign, side: Side) -> BTreeMap<String, u32> {
    let market = campaign.market(side);
    let economy = campaign.economy(side);
    let mut budget: BTreeMap<String, u32> =
        economy.pool().iter().filter(|(_, n)| **n > 0).map(|(id, n)| (id.to_string(), *n)).collect();
    for item in &market.catalog.items {
        let CatalogItem::Unit(unit) = item else {
            continue;
        };
        let id = unit.id.to_string();
        let free = market.granted(unit.id.as_str()) + campaign.comeback_spawns(side, unit);
        if market.unlimited(unit, economy) {
            budget.remove(&id);
        } else if market.balance.is_unlock(unit.category.id()) {
            budget.insert(id, free);
        } else {
            *budget.entry(id).or_default() += free;
        }
    }
    budget
}

/// Bot quota for one side. A unit unlocked for good is unlimited for bots too (left out), heroes included; a locked
/// unlock-mode unit is 0. Counted reinforcements and vehicles get the bot quota plus grants; counted heroes are 0, so
/// bots on a side with humans never spawn them.
fn bot_budget(campaign: &Campaign, side: Side) -> BTreeMap<String, u32> {
    let market = campaign.market(side);
    let economy = campaign.economy(side);
    let mut budget = BTreeMap::new();
    for item in &market.catalog.items {
        let CatalogItem::Unit(unit) = item else {
            continue;
        };
        let id = unit.id.to_string();
        if market.unlimited(unit, economy) {
            // Unlimited for the humans, so unlimited for the bots too: left out.
        } else if !ItemCategory::has_bot_quota(unit.category.id()) || market.balance.is_unlock(unit.category.id()) {
            budget.insert(id, 0);
        } else {
            let quota = economy.bot_pool().get(&unit.id).copied().unwrap_or(0);
            budget.insert(id, quota + market.bot_granted(unit));
        }
    }
    budget
}

/// The rung of an upgrade a side fights with (bought plus grants, or the comeback's when higher).
fn rung_of(campaign: &Campaign, side: Side, upgrade: &str) -> u32 {
    match campaign.market(side).catalog.find(upgrade) {
        Some(CatalogItem::Upgrade(row)) => campaign.battle_rung(side, row),
        _ => 0,
    }
}

/// The label or unlock rank of the rung of an upgrade a side fights with, as a number.
fn rung_value(campaign: &Campaign, side: Side, upgrade: &str, rank: bool) -> u32 {
    let market = campaign.market(side);
    let Some(CatalogItem::Upgrade(row)) = market.catalog.find(upgrade) else {
        return 0;
    };
    let index = usize::try_from(campaign.battle_rung(side, row)).unwrap_or(0);
    row.tiers
        .get(index)
        .map_or(0, |tier| tier.rung.unlock_rank.filter(|_| rank).unwrap_or_else(|| tier.rung.label.trim().parse().unwrap_or(0)))
}

/// A side's owned gun, attachment, and star-card rank.
fn progression(campaign: &Campaign, side: Side) -> Progression {
    Progression {
        gun_tier: rung_value(campaign, side, "gun-tier", false),
        attachment_tier: rung_value(campaign, side, "gun-attachments", false),
        card_rank: rung_value(campaign, side, "star-unlocks", true),
    }
}

/// The native ranks the star-unlock rungs grant.
fn shop_ranks(content: &Content) -> Vec<u32> {
    content
        .shop_rules()
        .upgrade("star-unlocks")
        .map(|upgrade| {
            upgrade.tiers.iter().filter_map(|tier| tier.unlock_rank.or_else(|| tier.label.trim().parse().ok())).collect()
        })
        .unwrap_or_default()
}

/// Seated players in seat order: the plugin config's roster at launch, and the link's roster updates after.
#[must_use]
pub fn roster_rows(campaign: &Campaign) -> Vec<RosterRow> {
    campaign
        .roster()
        .iter()
        .map(|(id, player)| RosterRow {
            player_id: id.to_string(),
            name: player.battle_name().to_owned(),
            side: player.side,
            kyber_user_id: player.kyber.as_ref().map(|kyber| kyber.user_id.clone()),
        })
        .collect()
}

/// The reinforcement table: both active factions' items, then every other faction's kits and the shared
/// map vehicles locked at zero, so cross-era kits can never spawn for free. On-rails kits are left out.
fn units(factions: &PerSide<Option<&Faction>>, content: &Content) -> Vec<UnitRow> {
    let rules = content.kit_rules();
    let mut table = Table { rows: active_rows(factions, rules), seen: BTreeSet::new(), rules };
    table.seen = table.rows.iter().flat_map(|row| row.asset_names.iter().map(|kit| kit.to_lowercase())).collect();
    let active: Vec<&str> = factions.iter().filter_map(|(_, faction)| faction.map(|f| f.id.as_str())).collect();
    for faction in content.factions().map(|entry| &entry.value).filter(|faction| !active.contains(&faction.id.as_str())) {
        for item in &faction.items {
            let row = Locked {
                item_id: format!("__locked:{}:{}", faction.id, item.id),
                faction_id: faction.id.as_str(),
                name: &item.name,
            };
            table.lock(&row, item.category.id(), item.kits());
        }
    }
    let shared = Locked { item_id: "__locked:shared:map-vehicles".to_owned(), faction_id: "shared", name: "Shared Map Vehicles" };
    table.lock(&shared, "vehicles", &rules.shared_locked_vehicle_kits);
    table.rows
}

/// The rows of both active factions' items, without on-rails kits.
fn active_rows(factions: &PerSide<Option<&Faction>>, rules: &KitRules) -> Vec<UnitRow> {
    let mut rows = Vec::new();
    for (side, faction) in factions.iter() {
        let Some(faction) = faction else { continue };
        for item in &faction.items {
            let kits: Vec<String> = item.kits().iter().filter(|kit| !rules.is_rail(kit)).cloned().collect();
            rows.push(UnitRow {
                item_id: item.id.to_string(),
                faction_id: faction.id.to_string(),
                shop_name: item.name.clone(),
                verified: !kits.is_empty(),
                asset_names: kits,
                side: Some(side),
                category: item.category.id().to_owned(),
            });
        }
    }
    rows
}

/// The reinforcement table being built, and every kit it already names (lowercase).
struct Table<'a> {
    rows: Vec<UnitRow>,
    seen: BTreeSet<String>,
    rules: &'a KitRules,
}

/// Who a locked row is for.
struct Locked<'a> {
    item_id: String,
    faction_id: &'a str,
    name: &'a str,
}

impl Table<'_> {
    /// Adds a row locked at zero for the kits no earlier row names; a row with none left is skipped.
    fn lock(&mut self, locked: &Locked<'_>, category: &str, kits: &[String]) {
        let fresh: Vec<String> =
            kits.iter().filter(|kit| !self.seen.contains(&kit.to_lowercase()) && !self.rules.is_rail(kit)).cloned().collect();
        if fresh.is_empty() {
            return;
        }
        self.seen.extend(fresh.iter().map(|kit| kit.to_lowercase()));
        self.rows.push(UnitRow {
            item_id: locked.item_id.clone(),
            faction_id: locked.faction_id.to_owned(),
            shop_name: locked.name.to_owned(),
            asset_names: fresh,
            verified: true,
            side: None,
            category: category.to_owned(),
        });
    }
}
