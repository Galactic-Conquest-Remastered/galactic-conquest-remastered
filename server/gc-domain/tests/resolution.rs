//! Turn resolution: order of sides, neutral capture, invasions, battle outcomes, and respawn.

mod support;

use gc_content::Side;
use gc_domain::{Command, Event, IncomeSource, PhaseName, Reject, Stage};
use support::{Driver, Options};

#[test]
fn starting_opens_turn_one_planning_with_one_ship_per_side() {
    let driver = Driver::started(&Options::default());
    assert_eq!(driver.phase(), PhaseName::Planning);
    assert_eq!(driver.campaign.turn().number, 1);
    assert_eq!(driver.ship_planets(Side::A), [Some("acap".to_owned())]);
    assert_eq!(driver.ship_planets(Side::B), [Some("bcap".to_owned())]);
}

#[test]
fn a_plain_move_jumps_one_lane_and_the_turn_advances() {
    let mut driver = Driver::started(&Options::default());
    driver.order(Side::A, "a2").unwrap();
    let events = driver.confirm_both();
    assert_eq!(driver.ship_planets(Side::A), [Some("a2".to_owned())]);
    assert_eq!(driver.campaign.turn().number, 2);
    assert!(
        events
            .iter()
            .any(|event| matches!(event, Event::ShipMoved { side: Side::A, .. }))
    );
}

#[test]
fn moving_onto_a_capturable_neutral_captures_it_without_a_battle_and_pays_the_conquer_credit() {
    let mut driver = Driver::started(&Options::default());
    driver.order(Side::A, "a2").unwrap();
    driver.confirm_both();
    let before = (driver.credits(Side::A), driver.credits(Side::B));
    driver.order(Side::A, "n1").unwrap();
    driver.confirm_both();
    assert_eq!(driver.owner("n1"), Some(Side::A));
    assert_eq!(
        driver.credits(Side::A),
        before.0 + 500,
        "half of the 1000 win reward"
    );
    assert_eq!(driver.credits(Side::B), before.1);
    assert_eq!(driver.phase(), PhaseName::Planning);
}

#[test]
fn every_credit_a_side_earns_is_reported_with_its_source_and_world() {
    let mut driver = Driver::started(&Options::default());
    driver.order(Side::A, "a2").unwrap();
    driver.confirm_both();
    let before = driver.credits(Side::A);
    driver.order(Side::A, "n1").unwrap();
    let events = driver.confirm_both();
    let earned: u64 = events
        .iter()
        .filter_map(|event| match event {
            Event::CreditsEarned {
                side: Side::A,
                amount,
                ..
            } => Some(amount.get()),
            _ => None,
        })
        .sum();
    assert_eq!(driver.credits(Side::A), before + earned);
    assert!(events.iter().any(|event| matches!(
        event,
        Event::CreditsEarned { side: Side::A, source: IncomeSource::Conquered, planet: Some(planet), .. } if planet.as_str() == "n1"
    )));
    assert!(
        events
            .iter()
            .filter(|event| matches!(event, Event::CreditsEarned { .. }))
            .all(|event| !event.visible_to(Some(Side::B)))
    );
}

#[test]
fn the_conquer_credit_follows_the_conquer_percent() {
    let mut driver = Driver::started(&Options {
        settings: serde_json::json!({ "gameplay": { "conquerPercent": 20 } }),
        ..Options::default()
    });
    driver.order(Side::A, "a2").unwrap();
    driver.confirm_both();
    let before = driver.credits(Side::A);
    driver.order(Side::A, "n1").unwrap();
    driver.confirm_both();
    assert_eq!(driver.credits(Side::A), before + 200);
}

#[test]
fn a_waypoint_is_never_captured() {
    let mut driver = Driver::started(&Options::default());
    driver.order(Side::A, "a2").unwrap();
    driver.confirm_both();
    driver.order(Side::A, "w1").unwrap();
    driver.confirm_both();
    assert_eq!(driver.owner("w1"), None);
    assert_eq!(driver.ship_planets(Side::A), [Some("w1".to_owned())]);
}

#[test]
fn jumping_into_an_enemy_world_starts_a_ground_battle() {
    let mut driver = Driver::started(&Options::default());
    driver.order(Side::B, "b2").unwrap();
    driver.confirm_both();
    driver.order(Side::A, "a2").unwrap();
    driver.confirm_both();
    driver.order(Side::A, "w1").unwrap();
    driver.confirm_both();
    driver.order(Side::A, "b2").unwrap();
    let events = driver.confirm_both();
    let fight = events.iter().find_map(|event| match event {
        Event::BattleDeclared { fight } => Some(fight.clone()),
        _ => None,
    });
    let fight = fight.expect("a battle is declared");
    assert_eq!(
        fight.stage,
        Stage::Orbit,
        "b's ship sits on b2, so it is an orbit fight"
    );
    assert_eq!(driver.phase(), PhaseName::Battle);
}

#[test]
fn an_orbit_win_destroys_the_defender_and_takes_the_world_with_pay() {
    let mut driver = Driver::started(&Options::default());
    driver.order(Side::A, "bcap").unwrap();
    driver.confirm_both();
    assert_eq!(driver.phase(), PhaseName::Battle);
    let before = driver.credits(Side::A);
    driver.report(Side::A).unwrap();
    assert_eq!(driver.owner("bcap"), Some(Side::A));
    assert!(
        driver.credits(Side::A) > before,
        "an enemy-owned world pays the winner"
    );
}

#[test]
fn losing_the_orbit_fight_destroys_the_attacker_and_it_respawns_next_turn() {
    let mut driver = Driver::started(&Options {
        settings: serde_json::json!({ "gameplay": { "respawnTurns": 0 } }),
        ..Options::default()
    });
    driver.order(Side::A, "bcap").unwrap();
    driver.confirm_both();
    let events = driver.report(Side::B).unwrap();
    assert!(
        events
            .iter()
            .any(|event| matches!(event, Event::ShipDestroyed { side: Side::A, .. }))
    );
    assert_eq!(driver.owner("bcap"), Some(Side::B));
    assert_eq!(driver.campaign.turn().number, 2);
    assert_eq!(
        driver.ship_planets(Side::A),
        [Some("acap".to_owned())],
        "the last ship respawns at the free capital"
    );
}

#[test]
fn a_result_for_a_side_not_fighting_is_rejected() {
    let mut driver = Driver::started(&Options::default());
    driver.order(Side::A, "bcap").unwrap();
    driver.confirm_both();
    let reported = driver.report(Side::A);
    assert!(reported.is_ok());
    assert_eq!(
        driver.report(Side::A),
        Err(Reject::WrongPhase),
        "a second report finds no battle"
    );
}

#[test]
fn only_the_host_or_server_may_report_a_battle() {
    let mut driver = Driver::started(&Options::default());
    driver.order(Side::A, "bcap").unwrap();
    driver.confirm_both();
    let report = Command::ReportBattle {
        winner: Side::A,
        report: gc_domain::Report::default(),
    };
    assert_eq!(driver.player(1, report.clone()), Err(Reject::NotAllowed));
    assert!(driver.system(report).is_ok());
}

#[test]
fn first_mover_alternates_each_turn() {
    let mut driver = Driver::started(&Options::default());
    driver.order(Side::A, "a2").unwrap();
    driver.order(Side::B, "b2").unwrap();
    let events = driver.confirm_both();
    let movers: Vec<Side> = events
        .iter()
        .filter_map(|event| match event {
            Event::ShipMoved { side, .. } => Some(*side),
            _ => None,
        })
        .collect();
    assert_eq!(movers, [Side::A, Side::B], "a moves first on odd turns");
    driver.order(Side::A, "n1").unwrap();
    driver.order(Side::B, "w1").unwrap();
    let events = driver.confirm_both();
    let movers: Vec<Side> = events
        .iter()
        .filter_map(|event| match event {
            Event::ShipMoved { side, .. } => Some(*side),
            _ => None,
        })
        .collect();
    assert_eq!(movers, [Side::B, Side::A], "b moves first on even turns");
}
