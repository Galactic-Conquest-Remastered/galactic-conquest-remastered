//! The comeback bonus: losses in a row (attacks and defences), the bonus until the next win, the ship the map shows it
//! on, the shop rows that show it, spending owned hero stock under it, and old saves.

mod support;

use std::collections::BTreeMap;

use gc_content::{PerSide, PlanetId, Side};
use gc_domain::{Campaign, Command, Comeback, Event, PlayerId, Report, Settings, ShopItemView, Viewer};
use serde_json::{Value, json};
use support::{Driver, Options, content};

/// A started 1v1 on `spec-line` with the given settings and instant respawns.
fn started(mut settings: Value) -> Driver {
    settings["gameplay"]["respawnTurns"] = json!(0);
    Driver::started(&Options { settings, ..Options::default() })
}

/// Side a flies into b's capital from wherever its ship is (its capital) and the battle goes to `winner`.
fn orbit_at_bcap(d: &mut Driver, winner: Side) -> Vec<Event> {
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    d.report(winner).unwrap()
}

/// The comeback events of a batch.
fn comeback_events(events: &[Event]) -> Vec<Event> {
    events
        .iter()
        .filter(|event| matches!(event, Event::ComebackGained { .. } | Event::ShipRespawned { comeback: true, .. }))
        .cloned()
        .collect()
}

#[test]
fn two_failed_attacks_give_the_comeback_shown_on_the_respawned_ship() {
    let mut d = started(json!({ "comebackAfterLosses": 2 }));
    let first = orbit_at_bcap(&mut d, Side::B);
    assert_eq!(d.campaign.streak(Side::A).losses, 1);
    assert!(!d.campaign.streak(Side::A).active() && comeback_events(&first).is_empty());
    let second = orbit_at_bcap(&mut d, Side::B);
    let respawned = d.only_ship(Side::A);
    assert_eq!(d.campaign.streak(Side::A).comeback, Some(Comeback { battle: 2, ship: Some(respawned), on_respawn: true }));
    assert_eq!(
        comeback_events(&second),
        vec![
            Event::ComebackGained { side: Side::A, ship: None },
            Event::ShipRespawned { side: Side::A, ship: respawned, planet: Some(PlanetId::new("acap")), comeback: true },
        ],
        "the bonus waits for the side's respawn and rides on its banner"
    );
    assert_eq!(d.campaign.streak(Side::B).losses, 0);
    assert!(d.campaign.view(Viewer::Spectator, d.now()).comebacks[Side::A].is_some(), "both sides see it");
}

#[test]
fn a_lost_defence_counts_and_a_win_ends_the_bonus() {
    let mut d = started(json!({ "comebackAfterLosses": 1 }));
    orbit_at_bcap(&mut d, Side::B);
    assert!(d.campaign.streak(Side::A).active());
    orbit_at_bcap(&mut d, Side::A);
    assert_eq!(d.campaign.streak(Side::A).losses, 0);
    assert!(!d.campaign.streak(Side::A).active(), "the win ends side a's bonus");
    assert!(d.campaign.streak(Side::B).active(), "losing its capital's defence gives side b the bonus");
}

#[test]
fn a_side_that_keeps_a_ship_shows_the_bonus_on_its_ship_nearest_the_battle() {
    let mut d = started(json!({ "comebackAfterLosses": 1, "gameplay": { "startingUnits": 10 } }));
    d.ok(1, Command::BuyShip { planet: PlanetId::new("b2") });
    let events = orbit_at_bcap(&mut d, Side::A);
    let survivor = d.only_ship(Side::B);
    assert_eq!(d.campaign.streak(Side::B).comeback, Some(Comeback { battle: 1, ship: Some(survivor), on_respawn: false }));
    assert_eq!(comeback_events(&events), vec![Event::ComebackGained { side: Side::B, ship: Some(survivor) }]);
}

#[test]
fn a_zero_setting_turns_the_comeback_off() {
    let mut d = started(json!({ "comebackAfterLosses": 0 }));
    for _ in 0..3 {
        orbit_at_bcap(&mut d, Side::B);
    }
    assert_eq!(d.campaign.streak(Side::A).losses, 3);
    assert!(!d.campaign.streak(Side::A).active());
}

#[test]
fn the_setting_defaults_to_four_and_stops_at_ten() {
    let settings = |patch: Value| Settings::from_json(&patch, &content());
    assert_eq!(settings(json!({ "galaxyId": "spec-line" })).unwrap().comeback_after_losses, 4);
    assert_eq!(settings(json!({ "galaxyId": "spec-line", "comebackAfterLosses": 10 })).unwrap().comeback_after_losses, 10);
    assert!(settings(json!({ "galaxyId": "spec-line", "comebackAfterLosses": 11 })).is_err());
}

#[test]
fn the_shop_shows_a_comeback_spawn_on_every_hero_and_the_top_gun_tier() {
    let mut d = started(json!({ "comebackAfterLosses": 1 }));
    let shop = |d: &Driver| d.campaign.view(Viewer::Seat(PlayerId::new(0)), d.now()).shop.unwrap();
    let before = shop(&d);
    assert!(!before.comeback);
    orbit_at_bcap(&mut d, Side::B);
    let after = shop(&d);
    assert!(after.comeback);
    let mut heroes = 0;
    for (old, new) in before.items.iter().zip(&after.items) {
        match (old, new) {
            (ShopItemView::Unit { comeback: 0, .. }, ShopItemView::Unit { category, comeback, .. }) => {
                assert_eq!(*comeback, u32::from(category == "heroes"), "{category}");
                heroes += comeback;
            }
            (ShopItemView::Upgrade { comeback_index: None, .. }, ShopItemView::Upgrade { id, tiers, owned_index, comeback_index, .. }) => {
                let top = u32::try_from(tiers.len() - 1).unwrap();
                assert_eq!(*comeback_index, (id.as_str() == "gun-tier").then_some(top), "{id}");
                let expected_owned = match id.as_str() {
                    "gun-tier" => 1,
                    "star-unlocks" => 1,
                    _ => 0,
                };
                assert_eq!(*owned_index, expected_owned, "the shop still sells the rungs: the bonus ends with the next win");
            }
            _ => panic!("rows changed shape or showed a comeback before it"),
        }
    }
    assert!(heroes >= 5, "every rebel hero shows its comeback spawn");
}

#[test]
fn owned_hero_stock_dies_first_and_the_comeback_copy_comes_back() {
    let mut d = started(json!({ "comebackAfterLosses": 1, "gameplay": { "startingUnits": 50 } }));
    d.ok(0, Command::BuyItem { item: Driver::slug("luke") });
    orbit_at_bcap(&mut d, Side::B);
    assert_eq!(d.campaign.economy(Side::A).pool().get("luke").copied(), Some(1));
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    let used = PerSide::new(BTreeMap::from([("luke".to_owned(), 2)]), BTreeMap::new());
    let host = d.host().get();
    d.player(host, Command::ReportBattle { winner: Side::B, report: Report { used, ..Report::default() } }).unwrap();
    assert_eq!(d.campaign.economy(Side::A).pool().get("luke"), None, "the owned copy is spent; the bonus copy costs nothing");
    assert_eq!(comeback_spawns(&d, Side::A, "luke"), 1, "next battle has the comeback copy again");
}

#[test]
fn old_saves_without_streaks_or_the_setting_load_with_the_defaults() {
    let d = started(json!({ "comebackAfterLosses": 5 }));
    let mut saved = serde_json::to_value(&d.campaign).unwrap();
    let object = saved.as_object_mut().unwrap();
    object.remove("streaks");
    object["meta"]["settings"].as_object_mut().unwrap().remove("comebackAfterLosses");
    let loaded: Campaign = serde_json::from_value(saved).unwrap();
    assert_eq!(loaded.meta().settings.comeback_after_losses, 4);
    assert_eq!(*loaded.streak(Side::A), gc_domain::Streak::default());
}

/// The comeback spawn of a side's unit.
fn comeback_spawns(d: &Driver, side: Side, item: &str) -> u32 {
    match d.campaign.snapshot().catalogs[side].find(item) {
        Some(gc_domain::CatalogItem::Unit(unit)) => d.campaign.comeback_spawns(side, unit),
        _ => panic!("{item} is not a unit"),
    }
}

#[test]
fn in_unlock_mode_a_hero_unlocked_for_good_gets_no_comeback_spawn() {
    let mut d = started(json!({ "comebackAfterLosses": 1, "gameplay": { "startingUnits": 500, "modes": { "hero": "unlock" } } }));
    d.ok(0, Command::BuyItem { item: Driver::slug("luke") });
    orbit_at_bcap(&mut d, Side::B);
    assert_eq!(comeback_spawns(&d, Side::A, "luke"), 0, "unlocked before the bonus");
    assert_eq!(comeback_spawns(&d, Side::A, "leia"), 1);
    d.ok(0, Command::BuyItem { item: Driver::slug("leia") });
    assert_eq!(comeback_spawns(&d, Side::A, "leia"), 0, "unlocked during the bonus");
}
