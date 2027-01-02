//! Respawn turns: a lost last ship waits them out on the map, out of reach and unable to move, and old saves.

mod support;

use gc_content::{PlanetId, Side};
use gc_domain::{Campaign, Command, Event, PlayerId, Reject, Settings, ShipId, Stage, Viewer, WaitingView};
use serde_json::{Value, json};
use support::{Driver, Options, content};

/// A started 1v1 on `spec-line`: acap, a2 (a's shipyard), n1, b2 (b's shipyard), bcap.
fn started(settings: Value) -> Driver {
    Driver::started(&Options { settings, ..Options::default() })
}

/// A started 1v1 where the lost ship waits `turns` turns and both sides can afford fleets.
fn waiting(turns: u32) -> Driver {
    started(json!({ "gameplay": { "respawnTurns": turns, "startingUnits": 10 } }))
}

/// Side a attacks bcap and loses its only ship; the next turn is open.
fn lose_a(d: &mut Driver) -> (ShipId, Vec<Event>) {
    let lost = d.only_ship(Side::A);
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    (lost, d.report(Side::B).unwrap())
}

/// The waiting ship as `side`'s commander sees side a's fleet.
fn seen_by(d: &Driver, side: Side) -> Option<WaitingView> {
    let seat = PlayerId::new(d.commander_seat(side));
    d.campaign.view(Viewer::Seat(seat), d.now()).fleets[Side::A].respawning.clone()
}

/// The respawn events of a batch.
fn respawns(events: &[Event]) -> Vec<Event> {
    events.iter().filter(|event| matches!(event, Event::ShipRespawning { .. } | Event::ShipRespawned { .. })).cloned().collect()
}

#[test]
fn the_setting_defaults_to_one_and_runs_from_zero_to_three() {
    let turns = |gameplay: Value| Settings::from_json(&json!({ "galaxyId": "spec-line", "gameplay": gameplay }), &content()).map(|s| s.gameplay.respawn_turns);
    assert_eq!(turns(json!({})).unwrap(), 1);
    assert_eq!(turns(json!({ "respawnTurns": 0 })).unwrap(), 0);
    assert_eq!(turns(json!({ "respawnTurns": 3 })).unwrap(), 3);
    assert!(turns(json!({ "respawnTurns": 4 })).is_err());
}

#[test]
fn the_lost_ship_waits_a_turn_where_both_sides_see_it_and_nothing_can_move_it() {
    let mut d = waiting(1);
    let (lost, events) = lose_a(&mut d);
    let id = seen_by(&d, Side::A).expect("a ship waits").id;
    assert_ne!(id, lost);
    let planet = Some(PlanetId::new("acap"));
    assert_eq!(respawns(&events), [Event::ShipRespawning { side: Side::A, ship: id, planet: planet.clone(), turns: 1 }]);
    assert!(d.campaign.board().fleet(Side::A).ships().is_empty(), "a waiting ship is no ship yet");
    for side in Side::BOTH {
        assert_eq!(seen_by(&d, side), Some(WaitingView { id, planet: planet.clone(), turns: 1 }));
    }

    let commander = d.commander_seat(Side::A);
    let order = Command::SetOrder { ship: id, to: PlanetId::new("a2") };
    assert_eq!(d.player(commander, order.clone()), Err(Reject::UnknownShip));
    assert_eq!(d.player(commander, Command::ClearOrder { ship: id }), Err(Reject::UnknownShip));

    d.confirm(Side::A).expect("a waiting side can still end its turn");
    let back = d.confirm(Side::B).unwrap();
    assert_eq!(respawns(&back), [Event::ShipRespawned { side: Side::A, ship: id, planet, comeback: false }]);
    assert_eq!(seen_by(&d, Side::A), None);
    assert_eq!(d.only_ship(Side::A), id);
    assert_eq!(d.campaign.board().fleet(Side::A).ships()[0].regenerated_turn, Some(3));
    assert!(d.player(commander, order).is_ok(), "the ship moves again");
}

#[test]
fn three_turns_count_down_and_buying_goes_on() {
    let mut d = waiting(3);
    let (_, events) = lose_a(&mut d);
    let turns_of = |events: &[Event]| -> Vec<u32> {
        events.iter().filter_map(|event| if let Event::ShipRespawning { turns, .. } = event { Some(*turns) } else { None }).collect()
    };
    assert_eq!(turns_of(&events), [3]);
    let commander = d.commander_seat(Side::A);
    d.ok(commander, Command::BuyItem { item: Driver::slug("luke") });
    for left in [2, 1] {
        d.confirm(Side::A).unwrap();
        let events = d.confirm(Side::B).unwrap();
        assert_eq!(turns_of(&events), [left]);
    }
    d.confirm_both();
    assert_eq!((d.campaign.turn().number, d.ship_planets(Side::A)), (5, vec![Some("acap".to_owned())]));
}

#[test]
fn a_fleet_bought_while_waiting_moves_freely_and_the_waiting_ship_goes_to_the_next_site() {
    let mut d = waiting(3);
    lose_a(&mut d);
    let id = seen_by(&d, Side::A).unwrap().id;
    let commander = d.commander_seat(Side::A);
    d.ok(commander, Command::BuyShip { planet: PlanetId::new("a2") });
    d.confirm_both();
    d.order(Side::A, "acap").expect("the waiting ship does not block its world");
    d.confirm_both();
    d.confirm_both();
    let ships = d.campaign.board().fleet(Side::A).ships();
    let back = ships.iter().find(|ship| ship.id == id).expect("the waiting ship is back");
    assert_eq!(back.planet, Some(PlanetId::new("a2")), "acap is occupied by the bought fleet");
    assert_eq!(ships.len(), 2);
    assert!(ships.windows(2).all(|pair| pair[0].id < pair[1].id), "ships stay in id order");
}

#[test]
fn the_waiting_ship_counts_against_the_ship_cap() {
    let mut d = started(json!({ "gameplay": { "maxShips": 1, "startingUnits": 10 } }));
    lose_a(&mut d);
    let commander = d.commander_seat(Side::A);
    assert_eq!(d.player(commander, Command::BuyShip { planet: PlanetId::new("a2") }), Err(Reject::ShipLimit));
}

#[test]
fn an_enemy_takes_the_world_without_a_fight_in_orbit_and_the_ship_returns_elsewhere() {
    let mut d = waiting(1);
    lose_a(&mut d);
    let id = seen_by(&d, Side::A).unwrap().id;
    d.order(Side::B, "acap").unwrap();
    d.confirm_both();
    assert!(matches!(d.campaign.turn().phase, gc_domain::Phase::Battle { ref fight, .. } if fight.stage == Stage::Ground));
    let events = d.report(Side::B).unwrap();
    assert!(!events.iter().any(|event| matches!(event, Event::ShipDestroyed { side: Side::A, .. })));
    assert_eq!(d.owner("acap"), Some(Side::B));
    assert_eq!(d.only_ship(Side::A), id);
    assert_eq!(d.ship_planets(Side::A), [Some("a2".to_owned())]);
}

#[test]
fn with_no_free_world_the_ship_keeps_waiting() {
    let mut d = waiting(1);
    d.order(Side::B, "acap").unwrap();
    d.confirm_both();
    d.report(Side::B).unwrap();
    d.order(Side::B, "a2").unwrap();
    d.confirm_both();
    let events = d.report(Side::B).unwrap();
    assert!(matches!(respawns(&events)[..], [Event::ShipRespawning { turns: 0, .. }]));
    assert_eq!(seen_by(&d, Side::A).map(|ship| ship.turns), Some(0));
    assert!(d.campaign.board().fleet(Side::A).ships().is_empty());
    d.confirm(Side::A).expect("a side with nothing on the board can end its turn");
}

#[test]
fn a_comeback_rides_on_the_respawn_after_the_wait() {
    let mut d = started(json!({ "comebackAfterLosses": 1 }));
    let (_, events) = lose_a(&mut d);
    assert!(events.contains(&Event::ComebackGained { side: Side::A, ship: None }));
    let back = d.confirm_both();
    assert!(back.iter().any(|event| matches!(event, Event::ShipRespawned { side: Side::A, comeback: true, .. })));
}

#[test]
fn a_waiting_ship_survives_a_save_and_old_saves_wait_one_turn() {
    let mut d = waiting(3);
    lose_a(&mut d);
    let saved = serde_json::to_value(&d.campaign).unwrap();
    let loaded: Campaign = serde_json::from_value(saved.clone()).unwrap();
    assert_eq!(loaded.board().fleet(Side::A).waiting(), d.campaign.board().fleet(Side::A).waiting());

    let mut old = serde_json::to_value(&started(json!({ "gameplay": { "respawnTurns": 3 } })).campaign).unwrap();
    old["meta"]["settings"]["gameplay"].as_object_mut().unwrap().remove("respawnTurns").expect("the setting is saved");
    let loaded: Campaign = serde_json::from_value(old).unwrap();
    assert_eq!(loaded.meta().settings.gameplay.respawn_turns, 1);
    assert_eq!(loaded.board().fleet(Side::A).waiting(), None);
}
