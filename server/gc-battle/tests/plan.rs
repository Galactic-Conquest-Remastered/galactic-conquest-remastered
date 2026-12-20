//! Battle planning: the player cap the server and plugin share, and factions the content lost.

#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

use std::collections::BTreeMap;

use gc_battle::{Host, Keys, Link, plan, roster_rows};
use gc_content::Side;
use gc_domain::{Actor, BotDifficulty, Command, ModSync, Phase, PlayerId, SyncStatus};
use serde_json::{Value, json};
use support::{Driver, Options, content, content_without};

/// A campaign whose side `a` ship has jumped into `b`'s capital.
fn in_battle() -> Driver {
    in_battle_with(json!({}))
}

/// [`in_battle`] with host settings.
fn in_battle_with(settings: Value) -> Driver {
    let mut driver = Driver::started(&Options { settings, ..Options::default() });
    driver.order(Side::A, "bcap").unwrap();
    driver.confirm_both();
    driver
}

/// The Kyber mode of the battle being fought.
fn fight_mode(driver: &Driver) -> String {
    let Phase::Battle { fight, .. } = &driver.campaign.turn().phase else { panic!("no battle") };
    fight.mode.clone()
}

/// A host with no Kyber cap.
fn open_host() -> Host {
    Host { ingest_port: 1, link: Link::Dial(2), max_players: None }
}

/// Throwaway match keys.
fn keys() -> Keys {
    Keys { match_key: "k".to_owned(), secret: "s".to_owned() }
}

#[test]
fn kyber_team_one_is_the_eralocks_first_faction_not_the_attacker() {
    let rebels_on_b = in_battle_with(json!({ "factions": { "a": "galactic-empire", "b": "rebel-alliance" } }));
    let planned = plan(&rebels_on_b.campaign, &content(), open_host(), keys()).unwrap();
    assert_eq!(planned.armed.teams, BTreeMap::from([(1, Side::B), (2, Side::A)]), "side a attacks, but the Rebels hold team 1");
    assert_eq!(planned.plugin.teams, BTreeMap::from([("1", Side::B), ("2", Side::A)]));
    let rebels_on_a = plan(&in_battle().campaign, &content(), open_host(), keys()).unwrap();
    assert_eq!(rebels_on_a.armed.teams, BTreeMap::from([(1, Side::A), (2, Side::B)]));
}

#[test]
fn native_maps_load_no_eralock_and_give_team_one_to_the_eras_light_faction() {
    let empire_on_a = json!({ "factions": { "a": "galactic-empire", "b": "rebel-alliance" }, "expandedMaps": false });
    let planned = plan(&in_battle_with(empire_on_a).campaign, &content(), open_host(), keys()).unwrap();
    assert!(planned.spec.mods.iter().all(|entry| !entry.name.starts_with("EraLock")), "{:?}", planned.spec.mods);
    assert_eq!(planned.armed.teams, BTreeMap::from([(1, Side::B), (2, Side::A)]), "the Rebels hold the light team on OT worlds");
}

#[test]
fn with_the_shop_off_the_plugin_config_carries_no_shop_limits() {
    let shop_on = plan(&in_battle().campaign, &content(), open_host(), keys()).unwrap().plugin;
    let shop_off = plan(&in_battle_with(json!({ "shopEnabled": false })).campaign, &content(), open_host(), keys()).unwrap().plugin;
    assert!(shop_on.shop.is_some() && shop_off.shop.is_none());
    assert!(!shop_on.allow_ai_reinforcements && shop_off.allow_ai_reinforcements, "no stock to guard from bots");
    let lua = shop_off.to_lua();
    for key in ["budget", "units", "revokedUnlocks", "starLevels", "progressionTiers", "spawnModes", "fallbackKit"] {
        assert!(shop_on.to_lua().contains(key) && !lua.contains(key), "{key}");
    }
}

/// Battlefront+ items are sold and limited only when the mod list has Battlefront+; another era's are then locked.
#[test]
fn battlefront_plus_items_are_sold_and_limited_only_with_battlefront_plus() {
    let stock = in_battle();
    let mut modded = Driver::started(&Options { settings: json!({ "mods": [{ "name": "Battlefront Plus", "version": "11.1.02a" }] }), ..Options::default() });
    let seats: Vec<PlayerId> = modded.campaign.roster().iter().map(|(id, _)| id).collect();
    for id in seats {
        let report = ModSync { status: SyncStatus::Synced, synced: 1, total: 1 };
        modded.send(Actor::Player(id), Command::ReportModSync(report)).unwrap();
    }
    modded.order(Side::A, "bcap").unwrap();
    modded.confirm_both();
    let units = |driver: &Driver| plan(&driver.campaign, &content(), open_host(), keys()).unwrap().plugin.shop.unwrap().units;
    let sells = |driver: &Driver, id: &str| driver.campaign.snapshot().catalogs[Side::A].find(id).is_some();
    assert!(!sells(&stock, "rebel-honor-guard") && sells(&modded, "rebel-honor-guard"));
    assert!(sells(&stock, "rebel-rocket-trooper") && sells(&modded, "rebel-rocket-trooper"));
    let stock_units = units(&stock);
    assert!(stock_units.iter().all(|row| !row.item_id.contains("honor-guard") && !row.item_id.contains("ahsoka")), "no BF+ rows");
    let modded_units = units(&modded);
    let honor_guard = modded_units.iter().find(|row| row.item_id == "rebel-honor-guard").expect("a BF+ reinforcement row");
    assert_eq!(honor_guard.side, Some(Side::A));
    assert!(honor_guard.asset_names.iter().any(|kit| kit.ends_with("Kit_Special_HonorGuard_AP")), "bots' kit is limited too");
    assert!(modded_units.iter().any(|row| row.item_id == "__locked:galactic-republic:ahsoka"), "another era's BF+ hero is locked");
}

/// Battlefront+ adds guns and star cards with no unlock bits: its campaigns sell no gear upgrades and send no gear limits.
#[test]
fn battlefront_plus_campaigns_sell_no_gear_and_leave_gear_unlimited() {
    let mut modded = Driver::started(&Options { settings: json!({ "mods": [{ "name": "BF+", "version": "1" }] }), ..Options::default() });
    let seats: Vec<PlayerId> = modded.campaign.roster().iter().map(|(id, _)| id).collect();
    for id in seats {
        modded.send(Actor::Player(id), Command::ReportModSync(ModSync { status: SyncStatus::Synced, synced: 1, total: 1 })).unwrap();
    }
    for upgrade in ["gun-tier", "gun-attachments", "star-level", "star-unlocks"] {
        assert!(modded.campaign.snapshot().catalogs[Side::A].find(upgrade).is_none(), "{upgrade}");
        assert!(in_battle().campaign.snapshot().catalogs[Side::A].find(upgrade).is_some(), "{upgrade}");
    }
    modded.order(Side::A, "bcap").unwrap();
    modded.confirm_both();
    let config = plan(&modded.campaign, &content(), open_host(), keys()).unwrap().plugin;
    assert!(config.shop.as_ref().unwrap().gear.is_none());
    let lua = config.to_lua();
    assert!(lua.contains("units"), "reinforcements stay limited");
    for key in ["revokedUnlocks", "starLevels", "progressionTiers"] {
        assert!(!lua.contains(key), "{key}");
    }
}

/// A 4-player battle whose side `a` seats three players (one offline) against one on `b`.
fn three_against_one(settings: Value) -> Driver {
    let mut driver = in_battle_with(settings);
    driver.ok(2, Command::Join { name: "Late2".into() });
    driver.system(Command::Presence { player: PlayerId::new(0), connected: false }).unwrap();
    driver.ok(3, Command::Join { name: "Late3".into() });
    assert_eq!(driver.campaign.roster().members(Side::A).len(), 3);
    driver
}

#[test]
fn the_server_has_room_for_bots_to_even_up_the_larger_side() {
    let balance = three_against_one(json!({ "maxPlayers": 4, "botFillTeams": true, "botFillCapacity": false }));
    assert_eq!(plan(&balance.campaign, &content(), open_host(), keys()).unwrap().spec.max_players, 6, "3v3 needs 6 slots");
    let off = three_against_one(json!({ "maxPlayers": 4, "botFillCapacity": false }));
    assert_eq!(plan(&off.campaign, &content(), open_host(), keys()).unwrap().spec.max_players, 4, "no bots, no extra room");
}

#[test]
fn a_player_who_joins_mid_battle_is_in_the_roster_rows_the_link_sends() {
    let mut driver = in_battle();
    let launched = plan(&driver.campaign, &content(), open_host(), keys()).unwrap().plugin.players;
    driver.ok(2, Command::Join { name: "Late2".into() });
    let rows = roster_rows(&driver.campaign);
    let late = rows.iter().find(|row| row.name == "Late2").expect("the late joiner is listed");
    assert_eq!((late.player_id.as_str(), late.side), ("2", driver.campaign.roster().get(PlayerId::new(2)).unwrap().side));
    assert!(late.side.is_some(), "a late joiner is seated on a side");
    assert_eq!(rows.len(), launched.len() + 1, "the launch roster did not know them");
}

#[test]
fn the_server_and_the_plugin_get_the_same_clamped_player_cap() {
    let driver = in_battle_with(json!({ "botFillCapacity": false }));
    let tiny = plan(&driver.campaign, &content(), Host { ingest_port: 1, link: Link::Dial(2), max_players: Some(1) }, keys()).unwrap();
    assert_eq!((tiny.spec.max_players, tiny.plugin.max_players), (2, 2), "a Kyber cap of 1 is raised to the minimum of 2");
    let open = plan(&driver.campaign, &content(), Host { ingest_port: 1, link: Link::Dial(2), max_players: None }, keys()).unwrap();
    assert_eq!(open.spec.max_players, open.plugin.max_players);
}

#[test]
fn a_vanilla_battle_size_fills_to_the_modes_player_count() {
    let driver = in_battle_with(json!({ "maxPlayers": 12, "botFillCapacity": true, "battleSize": "vanilla" }));
    let vanilla = content().maps().max_players(&fight_mode(&driver)).expect("the test battle's mode is in the catalog");
    let planned = plan(&driver.campaign, &content(), open_host(), keys()).unwrap();
    assert_eq!(planned.plugin.max_players, vanilla, "bots fill to the mode's size, not max players");
    assert_eq!(planned.spec.max_players, vanilla.max(12), "the server has room for the seated players and the bots");
}

#[test]
fn a_custom_battle_size_fills_to_max_players_in_every_mode() {
    let driver = in_battle_with(json!({ "maxPlayers": 12, "botFillCapacity": true, "battleSize": "custom" }));
    let planned = plan(&driver.campaign, &content(), open_host(), keys()).unwrap();
    assert_eq!((planned.spec.max_players, planned.plugin.max_players), (12, 12));
}

#[test]
fn a_campaign_faction_the_content_lost_is_reported() {
    let driver = in_battle();
    let lost = driver.campaign.snapshot().factions[Side::B].id.clone();
    let planned =
        plan(&driver.campaign, &content_without(lost.as_str()), Host { ingest_port: 1, link: Link::Listen(2), max_players: None }, keys()).unwrap();
    assert_eq!(planned.missing_factions, vec![lost]);
    let units = &planned.plugin.shop.expect("the shop is on").units;
    assert!(units.iter().all(|row| row.side != Some(Side::B)), "no units are invented for the lost faction");
}

#[test]
fn star_unlock_rung_drives_bot_card_rank_and_revokes_reinforcement_cards() {
    let mut driver = Driver::started(&Options {
        settings: json!({
            "gameplay": {
                "startingUnits": 20,
                "loadout": { "a": { "starUnlocks": 0 }, "b": { "starUnlocks": 0 } }
            }
        }),
        ..Options::default()
    });
    // Buy star-unlocks to rung 2 (native rank 5) on Side A only.
    let star_unlocks = gc_content::Slug::parse("star-unlocks").unwrap();
    driver.ok(0, Command::BuyItem { item: star_unlocks.clone() });
    driver.ok(0, Command::BuyItem { item: star_unlocks });
    driver.order(Side::A, "bcap").unwrap();
    driver.confirm_both();

    let shop = plan(&driver.campaign, &content(), open_host(), keys()).unwrap().plugin.shop.expect("shop on");
    let shop = shop.gear.expect("stock gear is limited");
    assert_eq!(shop.progression_tiers[Side::A].card_rank, 2, "bot progression carries the 0..4 shop rung, not native rank 5");
    assert_eq!(shop.progression_tiers[Side::B].card_rank, 0);
    // Enforcer BonusHealth (bit 630, rank 10) is revoked on both; Enforcer WeaponModActiveTime (bit 631, rank 5) is unlocked on A only.
    assert!(shop.revoked_unlocks.a.contains(&630));
    assert!(!shop.revoked_unlocks.a.contains(&631));
    assert!(shop.revoked_unlocks.b.contains(&630));
    assert!(shop.revoked_unlocks.b.contains(&631));
}

#[test]
fn singleplayer_sends_bot_caps_by_difficulty_and_battle_size_and_multiplayer_leaves_them_to_the_mode() {
    let mp = in_battle();
    let mp_plan = plan(&mp.campaign, &content(), open_host(), keys()).unwrap();
    assert!(!mp_plan.plugin.singleplayer);
    assert_eq!(mp_plan.plugin.bot_caps, None);

    for difficulty in [BotDifficulty::Padawan, BotDifficulty::Knight, BotDifficulty::Master] {
        let name = serde_json::to_value(difficulty).unwrap();
        let mut sp = Driver::started(&Options {
            settings: json!({ "botDifficulty": name }),
            seats: vec![support::seat(0, Side::A)],
            singleplayer: true,
            ..Options::default()
        });
        sp.order(Side::A, "bcap").unwrap();
        sp.confirm(Side::A).unwrap();
        sp.send(gc_domain::Actor::Ai(Side::B), Command::ConfirmTurn).unwrap();
        let sp_plan = plan(&sp.campaign, &content(), open_host(), keys()).unwrap();
        let large = sp_plan.plugin.max_players / 2 >= gc_domain::LARGE_BATTLE_SIDE;
        assert!(sp_plan.plugin.singleplayer);
        assert_eq!(sp_plan.plugin.bot_caps, Some(difficulty.bot_reinforcement_caps(large)));
    }
}

#[test]
fn bots_on_a_human_side_get_the_bot_quota_of_reinforcements_and_vehicles_and_no_heroes() {
    let driver = in_battle();
    let shop = plan(&driver.campaign, &content(), open_host(), keys()).unwrap().plugin.shop.unwrap();
    let market = driver.campaign.market(Side::A);
    let mut quota_rows = 0;
    for item in &market.catalog.items {
        let gc_domain::CatalogItem::Unit(unit) = item else { continue };
        let category = unit.category.id();
        let quota = shop.bot_budget[Side::A].get(unit.id.as_str());
        if category == "heroes" {
            assert_eq!(quota, Some(&0), "{} is players only", unit.id);
        } else if !market.balance.is_unlock(category) {
            let expected = driver.campaign.economy(Side::A).bot_pool().get(&unit.id).copied().unwrap_or(0)
                + market.granted(unit.id.as_str());
            assert_eq!(quota, Some(&expected), "{}", unit.id);
            quota_rows += 1;
        }
    }
    assert!(quota_rows > 0, "arrange: some count-mode rows");
}

/// Side `a` (owning one Luke, and Leia unlocked for good in unlock mode when `unlock_heroes`) loses its first attack
/// and, with the comeback after one loss, attacks `b`'s capital again.
fn comeback_battle(unlock_heroes: bool) -> Driver {
    let mode = if unlock_heroes { "unlock" } else { "count" };
    let mut driver = Driver::started(&Options {
        settings: json!({ "comebackAfterLosses": 1, "gameplay": { "startingUnits": 500, "modes": { "hero": mode } } }),
        ..Options::default()
    });
    let hero = if unlock_heroes { "leia" } else { "luke" };
    driver.ok(0, Command::BuyItem { item: gc_content::Slug::parse(hero).unwrap() });
    driver.order(Side::A, "bcap").unwrap();
    driver.confirm_both();
    driver.report(Side::B).unwrap();
    assert!(driver.campaign.streak(Side::A).active(), "arrange: side a has the comeback");
    driver.order(Side::A, "bcap").unwrap();
    driver.confirm_both();
    driver
}

#[test]
fn a_comeback_side_fights_with_one_more_of_every_hero_and_the_top_gun_tier() {
    let driver = comeback_battle(false);
    let shop = plan(&driver.campaign, &content(), open_host(), keys()).unwrap().plugin.shop.unwrap();
    assert_eq!(shop.budget[Side::A].get("luke"), Some(&2), "the owned Luke plus the comeback one");
    assert_eq!(shop.budget[Side::A].get("leia"), Some(&1), "a hero the side never bought");
    assert_eq!(shop.budget[Side::B].get("vader"), Some(&0), "side b has no comeback and owns no Vader");
    let gear = shop.gear.unwrap();
    assert_eq!(gear.progression_tiers[Side::A].gun_tier, 4, "the top gun tier");
    assert_eq!(gear.progression_tiers[Side::B].gun_tier, 2);
    assert!(gear.revoked_unlocks.a.len() < gear.revoked_unlocks.b.len(), "side a keeps its gun unlocks");
}

#[test]
fn in_unlock_mode_a_comeback_unlocks_each_locked_hero_once_and_leaves_unlocked_ones_unlimited() {
    let driver = comeback_battle(true);
    let budget = &plan(&driver.campaign, &content(), open_host(), keys()).unwrap().plugin.shop.unwrap().budget[Side::A];
    assert_eq!(budget.get("leia"), None, "unlocked for good: unlimited, no comeback copy");
    assert_eq!(budget.get("luke"), Some(&1), "locked: one comeback spawn");
}
