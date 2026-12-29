//! Ported spec (server/src/game/spec/planning): orders, end of turn, the clock, ship purchases, turn votes.

mod support;

use gc_content::{PerSide, PlanetId, Side};
use gc_domain::{Command, Event, PhaseName, PlayerId, Reject, Stage, Viewer, Vote};
use serde_json::{Value, json};
use support::{Driver, Options, seat};

/// One planning turn at the shipped default clock, in milliseconds.
const TURN_MS: u64 = 180_000;

#[test]
fn turn_ms_matches_the_shipped_default_clock() {
    assert_eq!(
        u64::from(gc_content::Balance::shipped().turn_seconds) * 1000,
        TURN_MS
    );
}

/// Four seats: 0 and 2 on a (0 commands), 1 and 3 on b (1 commands).
fn crowded(settings: Value) -> Driver {
    let mut d = Driver::lobby(&Options {
        settings,
        seats: vec![
            seat(0, Side::A),
            seat(1, Side::B),
            seat(2, Side::A),
            seat(3, Side::B),
        ],
        ..Options::default()
    });
    d.ok(
        0,
        Command::Start {
            commanders: PerSide::new(None, Some(PlayerId::new(1))),
        },
    );
    d
}

/// A started 1v1 with the given settings.
fn started(settings: Value) -> Driver {
    Driver::started(&Options {
        settings,
        ..Options::default()
    })
}

/// A started 1v1 rich enough for several ships.
fn rich() -> Driver {
    started(json!({ "gameplay": { "startingUnits": 10 } }))
}

/// A planet id.
fn planet(id: &str) -> PlanetId {
    PlanetId::new(id)
}

/// The view deadline of the planning clock.
fn deadline(d: &Driver) -> Option<u64> {
    d.campaign
        .view(Viewer::Seat(PlayerId::new(0)), d.now())
        .clock
        .and_then(|clock| clock.deadline)
        .map(gc_domain::Millis::get)
}

/// The paused remainder of the planning clock.
fn remaining(d: &Driver) -> Option<u64> {
    d.campaign
        .view(Viewer::Seat(PlayerId::new(0)), d.now())
        .clock
        .and_then(|clock| clock.paused_remaining_ms)
}

#[test]
fn the_commander_may_order_a_ship_one_hyperlane_jump() {
    let mut d = started(json!({}));
    assert!(d.order(Side::A, "a2").is_ok());
    assert_eq!(
        d.campaign.board().fleet(Side::A).ships()[0].order,
        Some(planet("a2"))
    );
}

#[test]
fn illegal_jumps_are_rejected() {
    for to in ["n1", "acap", "nowhere"] {
        let mut d = started(json!({}));
        assert_eq!(d.order(Side::A, to), Err(Reject::IllegalJump), "{to}");
    }
}

#[test]
fn a_ship_may_be_ordered_onto_an_enemy_world_that_holds_an_enemy_ship() {
    let mut d = started(json!({}));
    assert!(d.order(Side::A, "bcap").is_ok());
}

#[test]
fn a_non_commander_teammate_cannot_set_orders() {
    let mut d = crowded(json!({}));
    let ship = d.only_ship(Side::A);
    assert_eq!(
        d.player(
            2,
            Command::SetOrder {
                ship,
                to: planet("a2")
            }
        ),
        Err(Reject::NotCommander)
    );
}

#[test]
fn a_ship_id_always_names_a_ship_of_the_callers_own_side() {
    let mut d = started(json!({}));
    let ship = d.only_ship(Side::A);
    assert!(
        d.player(
            1,
            Command::SetOrder {
                ship,
                to: planet("b2")
            }
        )
        .is_ok()
    );
    assert_eq!(d.campaign.board().fleet(Side::A).ships()[0].order, None);
}

#[test]
fn an_unknown_seat_cannot_set_orders() {
    let mut d = started(json!({}));
    let ship = d.only_ship(Side::A);
    assert_eq!(
        d.player(
            42,
            Command::SetOrder {
                ship,
                to: planet("a2")
            }
        ),
        Err(Reject::UnknownPlayer)
    );
}

#[test]
fn a_later_order_for_the_same_ship_replaces_the_earlier_one() {
    let mut d = started(json!({}));
    d.order(Side::A, "a2").unwrap();
    d.order(Side::A, "bcap").unwrap();
    assert_eq!(
        d.campaign.board().fleet(Side::A).ships()[0].order,
        Some(planet("bcap"))
    );
}

#[test]
fn a_side_may_move_only_one_ship_per_turn() {
    let mut d = rich();
    d.ok(
        0,
        Command::BuyShip {
            planet: planet("a2"),
        },
    );
    let ships: Vec<_> = d
        .campaign
        .board()
        .fleet(Side::A)
        .ships()
        .iter()
        .map(|ship| ship.id)
        .collect();
    d.ok(
        0,
        Command::SetOrder {
            ship: ships[0],
            to: planet("bcap"),
        },
    );
    assert_eq!(
        d.player(
            0,
            Command::SetOrder {
                ship: ships[1],
                to: planet("n1")
            }
        ),
        Err(Reject::AnotherShipMoving)
    );
}

#[test]
fn a_ship_cannot_be_ordered_onto_a_planet_a_friendly_ship_holds() {
    let mut d = rich();
    d.ok(
        0,
        Command::BuyShip {
            planet: planet("a2"),
        },
    );
    let capital = d
        .campaign
        .board()
        .fleet(Side::A)
        .ships()
        .iter()
        .find(|ship| ship.planet == Some(planet("acap")))
        .unwrap()
        .id;
    assert_eq!(
        d.player(
            0,
            Command::SetOrder {
                ship: capital,
                to: planet("a2")
            }
        ),
        Err(Reject::IllegalJump)
    );
}

/// The counterpart of the friendly-ship refusal, on a neutral waypoint so only the ship is there to fight.
#[test]
fn a_ship_may_be_ordered_onto_a_planet_an_enemy_ship_holds_and_it_starts_an_orbit_battle() {
    let mut d = started(json!({}));
    d.order(Side::A, "a2").unwrap();
    d.order(Side::B, "b2").unwrap();
    d.confirm_both();
    d.order(Side::B, "w1").unwrap();
    d.confirm_both();
    assert!(d.order(Side::A, "w1").is_ok());
    let events = d.confirm_both();
    assert!(events.iter().any(|event| matches!(
        event,
        Event::BattleDeclared { fight } if fight.planet == planet("w1") && fight.attacker == Side::A && fight.stage == Stage::Orbit
    )));
}

#[test]
fn clearing_an_order_leaves_the_ship_holding() {
    let mut d = started(json!({}));
    d.order(Side::A, "a2").unwrap();
    let ship = d.only_ship(Side::A);
    d.ok(0, Command::ClearOrder { ship });
    assert_eq!(d.campaign.board().fleet(Side::A).ships()[0].order, None);
}

#[test]
fn orders_are_refused_outside_planning() {
    let mut d = Driver::lobby(&Options::default());
    let ship = d.only_ship(Side::A);
    assert_eq!(
        d.player(
            0,
            Command::SetOrder {
                ship,
                to: planet("a2")
            }
        ),
        Err(Reject::WrongPhase)
    );
}

#[test]
fn planning_ends_only_when_both_sides_are_done() {
    let mut d = started(json!({}));
    d.confirm(Side::A).unwrap();
    assert_eq!(d.campaign.turn().number, 1);
    d.confirm(Side::B).unwrap();
    assert_eq!(d.campaign.turn().number, 2);
}

#[test]
fn a_side_cannot_confirm_twice() {
    let mut d = started(json!({}));
    d.confirm(Side::A).unwrap();
    assert_eq!(d.confirm(Side::A), Err(Reject::TurnEnded));
}

#[test]
fn a_non_commander_cannot_end_the_sides_turn() {
    let mut d = crowded(json!({}));
    assert_eq!(d.player(2, Command::ConfirmTurn), Err(Reject::NotCommander));
    assert_eq!(d.player(2, Command::SkipTurn), Err(Reject::NotCommander));
}

#[test]
fn after_end_turn_orders_and_ship_purchases_are_locked() {
    let mut d = rich();
    d.order(Side::A, "a2").unwrap();
    d.confirm(Side::A).unwrap();
    let ship = d.only_ship(Side::A);
    assert_eq!(d.order(Side::A, "bcap"), Err(Reject::TurnEnded));
    assert_eq!(
        d.player(0, Command::ClearOrder { ship }),
        Err(Reject::TurnEnded)
    );
    assert_eq!(
        d.player(
            0,
            Command::BuyShip {
                planet: planet("a2")
            }
        ),
        Err(Reject::TurnEnded)
    );
}

#[test]
fn skipping_the_turn_clears_every_order_of_that_side() {
    let mut d = started(json!({}));
    d.order(Side::A, "a2").unwrap();
    d.ok(0, Command::SkipTurn);
    assert_eq!(d.campaign.board().fleet(Side::A).ships()[0].order, None);
    assert!(d.campaign.orders(Side::A).done());
}

#[test]
fn resume_turn_reopens_planning_with_orders_kept() {
    let mut d = started(json!({}));
    d.order(Side::A, "a2").unwrap();
    d.confirm(Side::A).unwrap();
    d.ok(0, Command::ReopenTurn);
    assert!(!d.campaign.orders(Side::A).done());
    assert_eq!(
        d.campaign.board().fleet(Side::A).ships()[0].order,
        Some(planet("a2"))
    );
}

#[test]
fn resume_turn_is_refused_while_open_once_resolution_started_and_for_teammates() {
    let mut d = started(json!({}));
    assert_eq!(d.player(0, Command::ReopenTurn), Err(Reject::TurnOpen));
    d.confirm_both();
    assert_eq!(
        d.player(0, Command::ReopenTurn),
        Err(Reject::TurnOpen),
        "the ended turn is gone; the new one is open"
    );
    let mut c = crowded(json!({}));
    c.ok(0, Command::ConfirmTurn);
    assert_eq!(c.player(2, Command::ReopenTurn), Err(Reject::NotCommander));
}

#[test]
fn the_timer_does_not_expire_before_the_deadline() {
    let mut d = started(json!({}));
    d.advance(TURN_MS - 1);
    d.system(Command::Tick).unwrap();
    assert_eq!(d.campaign.turn().number, 1);
}

#[test]
fn the_timer_expires_exactly_at_the_deadline_and_ends_planning_for_both_sides() {
    let mut d = started(json!({}));
    d.advance(TURN_MS);
    d.system(Command::Tick).unwrap();
    assert_eq!(d.campaign.turn().number, 2);
}

#[test]
fn a_turn_that_times_out_with_no_ship_orders_is_recorded_as_inaction() {
    let mut d = started(json!({}));
    d.advance(TURN_MS);
    d.system(Command::Tick).unwrap();
    assert_eq!(d.campaign.turn().last_inaction, Some(1));
}

#[test]
fn a_timed_out_turn_with_a_ship_order_is_not_inaction() {
    let mut d = started(json!({}));
    d.order(Side::A, "a2").unwrap();
    d.advance(TURN_MS);
    d.system(Command::Tick).unwrap();
    assert_eq!(d.campaign.turn().last_inaction, None);
}

#[test]
fn a_reloaded_turn_gets_its_full_time_back_and_waits_for_the_host() {
    let mut d = started(json!({}));
    d.advance(TURN_MS - 1);
    d.system(Command::Reload).unwrap();
    assert_eq!(deadline(&d), None, "the reloaded turn runs before the host continues");
    d.advance(TURN_MS * 10);
    d.system(Command::Tick).unwrap();
    assert_eq!(d.campaign.turn().number, 1);
    d.ok(0, Command::ResumeClock);
    d.advance(TURN_MS - 1);
    d.system(Command::Tick).unwrap();
    assert_eq!(d.campaign.turn().number, 1, "the resumed turn lost the time it had used before the reload");
}

#[test]
fn with_turn_seconds_zero_there_is_no_deadline() {
    let mut d = started(json!({ "gameplay": { "turnSeconds": 0 } }));
    assert_eq!(deadline(&d), None);
    d.advance(1_000_000_000);
    d.system(Command::Tick).unwrap();
    assert_eq!(d.campaign.turn().number, 1);
}

#[test]
fn singleplayer_has_no_deadline_even_with_turn_seconds_set_or_after_a_reload() {
    let mut d = Driver::started(&Options {
        seats: vec![seat(0, Side::A)],
        play: gc_domain::Play::Singleplayer,
        settings: json!({ "gameplay": { "turnSeconds": 120 } }),
        ..Options::default()
    });
    assert_eq!(deadline(&d), None);
    assert_eq!(remaining(&d), None);
    d.advance(1_000_000_000);
    d.system(Command::Tick).unwrap();
    assert_eq!(d.campaign.turn().number, 1, "a singleplayer turn timed out");
    d.system(Command::Reload).unwrap();
    d.ok(0, Command::ResumeClock);
    assert_eq!(deadline(&d), None, "a reloaded singleplayer save got a deadline");
    assert_eq!(d.campaign.next_deadline(), None);
}

#[test]
fn a_paused_clock_keeps_the_remaining_time_and_never_expires_while_paused() {
    let mut d = started(json!({}));
    d.advance(10_000);
    d.ok(0, Command::PauseClock);
    assert_eq!(remaining(&d), Some(TURN_MS - 10_000));
    d.advance(10_000_000);
    d.system(Command::Tick).unwrap();
    assert_eq!(d.campaign.turn().number, 1);
}

#[test]
fn resuming_restarts_the_countdown_from_the_remaining_time() {
    let mut d = started(json!({}));
    d.advance(10_000);
    d.ok(0, Command::PauseClock);
    d.advance(5_000);
    d.ok(0, Command::ResumeClock);
    assert_eq!(deadline(&d), Some(d.now().get() + TURN_MS - 10_000));
}

#[test]
fn pausing_twice_does_not_lose_time() {
    let mut d = started(json!({}));
    d.advance(10_000);
    d.ok(0, Command::PauseClock);
    d.advance(5_000);
    d.ok(0, Command::PauseClock);
    assert_eq!(remaining(&d), Some(TURN_MS - 10_000));
}

#[test]
fn only_the_host_or_the_system_may_pause_or_resume_the_clock() {
    let mut d = started(json!({}));
    assert_eq!(d.player(1, Command::PauseClock), Err(Reject::NotAllowed));
    assert!(d.system(Command::PauseClock).is_ok());
    assert_eq!(d.player(1, Command::ResumeClock), Err(Reject::NotAllowed));
    assert!(d.system(Command::ResumeClock).is_ok());
}

#[test]
fn each_new_planning_window_gets_a_fresh_full_deadline() {
    let mut d = started(json!({}));
    d.advance(30_000);
    d.confirm_both();
    assert_eq!(deadline(&d), Some(d.now().get() + TURN_MS));
}

#[test]
fn a_late_tick_after_both_confirmed_does_not_cut_short_the_next_turn() {
    let mut d = started(json!({}));
    d.confirm(Side::A).unwrap();
    d.advance(TURN_MS);
    d.confirm(Side::B).unwrap();
    d.system(Command::Tick).unwrap();
    assert_eq!(
        (d.campaign.turn().number, d.phase()),
        (2, PhaseName::Planning)
    );
}

#[test]
fn the_clock_pauses_while_a_side_has_nobody_connected_and_resumes_when_it_does() {
    let mut d = started(json!({}));
    d.system(Command::Presence {
        player: PlayerId::new(0),
        connected: false,
    })
    .unwrap();
    d.system(Command::Presence {
        player: PlayerId::new(1),
        connected: false,
    })
    .unwrap();
    d.system(Command::Presence {
        player: PlayerId::new(1),
        connected: true,
    })
    .unwrap();
    assert_eq!(d.campaign.waiting_for(), vec![Side::A]);
    d.advance(10_000_000);
    d.system(Command::Tick).unwrap();
    assert_eq!(d.campaign.turn().number, 1);
    assert!(deadline(&d).is_none());
    d.system(Command::Presence {
        player: PlayerId::new(0),
        connected: true,
    })
    .unwrap();
    assert_eq!(d.campaign.waiting_for(), Vec::<Side>::new());
    assert!(deadline(&d).is_some());
}

#[test]
fn planning_moves_are_refused_while_a_side_waits_for_players() {
    let mut d = started(json!({}));
    d.system(Command::Presence {
        player: PlayerId::new(1),
        connected: false,
    })
    .unwrap();
    assert_eq!(
        d.player(0, Command::ConfirmTurn),
        Err(Reject::WaitingForPlayers)
    );
    d.system(Command::Presence {
        player: PlayerId::new(1),
        connected: true,
    })
    .unwrap();
    d.ok(0, Command::ConfirmTurn);
}

#[test]
fn a_side_whose_last_player_leaves_for_good_waits_for_players() {
    let mut d = started(json!({}));
    d.ok(1, Command::Leave);
    assert_eq!(d.campaign.waiting_for(), vec![Side::B]);
    assert!(deadline(&d).is_none());
}

#[test]
fn the_commander_buys_a_ship_on_an_owned_empty_capturable_planet_for_the_faction_ship_cost() {
    let mut d = rich();
    let before = d.credits(Side::A);
    d.ok(
        0,
        Command::BuyShip {
            planet: planet("a2"),
        },
    );
    assert_eq!(
        d.credits(Side::A),
        before - d.campaign.snapshot().factions[Side::A].ship_cost.get()
    );
    assert!(d.ship_planets(Side::A).contains(&Some("a2".to_owned())));
    let ids: Vec<_> = d
        .campaign
        .board()
        .fleet(Side::A)
        .ships()
        .iter()
        .map(|ship| ship.id)
        .collect();
    assert_ne!(ids[0], ids[1]);
}

#[test]
fn ships_cannot_be_built_on_occupied_enemy_neutral_waypoint_or_incoming_planets() {
    for target in ["acap", "b2", "n1", "w1"] {
        let mut d = rich();
        assert_eq!(
            d.player(
                0,
                Command::BuyShip {
                    planet: planet(target)
                }
            ),
            Err(Reject::BadBuildPlanet),
            "{target}"
        );
    }
    let mut d = rich();
    d.order(Side::A, "a2").unwrap();
    assert_eq!(
        d.player(
            0,
            Command::BuyShip {
                planet: planet("a2")
            }
        ),
        Err(Reject::BadBuildPlanet)
    );
}

#[test]
fn ships_are_bought_only_on_a_shipyard_never_on_a_capital_or_a_plain_owned_world() {
    // spec-hero has a plain owned world (a2), a capital (acap), and no shipyards.
    let mut d = started(json!({ "galaxyId": "spec-hero", "gameplay": { "startingUnits": 10 } }));
    assert_eq!(
        d.player(
            0,
            Command::BuyShip {
                planet: planet("a2")
            }
        ),
        Err(Reject::BadBuildPlanet),
        "plain owned world"
    );
    d.order(Side::A, "a2").unwrap();
    d.confirm_both();
    let before = d.credits(Side::A);
    assert_eq!(
        d.player(
            0,
            Command::BuyShip {
                planet: planet("acap")
            }
        ),
        Err(Reject::BadBuildPlanet),
        "an empty capital is not a shipyard"
    );
    assert_eq!(
        d.player(
            0,
            Command::BuyShip {
                planet: planet("a2")
            }
        ),
        Err(Reject::BadBuildPlanet),
        "plain world, even with the ship on it"
    );
    assert_eq!(d.credits(Side::A), before, "a refused buy costs nothing");
    assert!(
        !d.ship_planets(Side::A).contains(&Some("acap".to_owned())),
        "nothing was built on the capital"
    );
}

#[test]
fn a_ship_cannot_be_bought_without_enough_credits_and_the_treasury_is_untouched() {
    let mut d = started(json!({}));
    let before = d.credits(Side::A);
    assert_eq!(
        d.player(
            0,
            Command::BuyShip {
                planet: planet("a2")
            }
        ),
        Err(Reject::NotEnoughCredits)
    );
    assert_eq!(d.credits(Side::A), before);
}

#[test]
fn a_ship_can_be_bought_with_exactly_the_ship_cost() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 3 } }));
    d.ok(
        0,
        Command::BuyShip {
            planet: planet("a2"),
        },
    );
    assert_eq!(d.credits(Side::A), 0);
}

#[test]
fn no_ship_can_be_bought_at_max_ships() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 10, "maxShips": 1 } }));
    assert_eq!(
        d.player(
            0,
            Command::BuyShip {
                planet: planet("a2")
            }
        ),
        Err(Reject::ShipLimit)
    );
}

#[test]
fn only_the_commander_may_buy_a_ship() {
    let mut d = crowded(json!({ "gameplay": { "startingUnits": 10 } }));
    assert_eq!(
        d.player(
            2,
            Command::BuyShip {
                planet: planet("a2")
            }
        ),
        Err(Reject::NotCommander)
    );
}

#[test]
fn a_later_fleet_vote_replaces_the_earlier_one_and_a_hold_vote_replaces_a_move_vote() {
    let mut d = crowded(json!({}));
    let ship = d.only_ship(Side::A);
    d.ok(
        2,
        Command::FleetVote {
            ship,
            to: planet("a2"),
        },
    );
    d.ok(
        2,
        Command::FleetVote {
            ship,
            to: planet("bcap"),
        },
    );
    assert_eq!(
        d.campaign.orders(Side::A).votes().get(&PlayerId::new(2)),
        Some(&Vote::Move {
            ship,
            to: planet("bcap")
        })
    );
    d.ok(2, Command::HoldVote { hold: Some(true) });
    assert_eq!(
        d.campaign.orders(Side::A).votes().get(&PlayerId::new(2)),
        Some(&Vote::Hold)
    );
}

#[test]
fn a_fleet_vote_two_jumps_away_is_rejected() {
    let mut d = crowded(json!({}));
    let ship = d.only_ship(Side::A);
    assert_eq!(
        d.player(
            2,
            Command::FleetVote {
                ship,
                to: planet("n1")
            }
        ),
        Err(Reject::BadVoteTarget)
    );
}

#[test]
fn a_hold_vote_without_a_value_toggles_and_the_commander_cannot_vote_hold() {
    let mut d = crowded(json!({}));
    d.ok(2, Command::HoldVote { hold: None });
    assert!(d.campaign.orders(Side::A).holds(PlayerId::new(2)));
    d.ok(2, Command::HoldVote { hold: None });
    assert!(!d.campaign.orders(Side::A).holds(PlayerId::new(2)));
    assert_eq!(
        d.player(0, Command::HoldVote { hold: Some(true) }),
        Err(Reject::CommanderCannot)
    );
}

#[test]
fn a_disconnected_player_cannot_cast_turn_votes() {
    let mut d = crowded(json!({}));
    d.system(Command::Presence {
        player: PlayerId::new(2),
        connected: false,
    })
    .unwrap();
    let ship = d.only_ship(Side::A);
    assert_eq!(
        d.player(2, Command::HoldVote { hold: Some(true) }),
        Err(Reject::NotOnSide)
    );
    assert_eq!(
        d.player(
            2,
            Command::FleetVote {
                ship,
                to: planet("a2")
            }
        ),
        Err(Reject::NotOnSide)
    );
}

#[test]
fn votes_are_advisory_and_reset_when_the_next_planning_window_opens() {
    let mut d = crowded(json!({}));
    let ship = d.only_ship(Side::A);
    d.ok(
        2,
        Command::FleetVote {
            ship,
            to: planet("a2"),
        },
    );
    d.confirm_both();
    assert_eq!(d.ship_planets(Side::A), vec![Some("acap".to_owned())]);
    assert!(d.campaign.orders(Side::A).votes().is_empty());
}

/// A side with no world and an unplaced ship can still end an untimed turn.
#[test]
fn a_side_left_with_only_an_unplaced_ship_can_end_its_turn_and_the_turn_resolves() {
    let mut d = started(json!({ "gameplay": { "turnSeconds": 0, "respawnTurns": 0 } }));
    d.order(Side::B, "acap").unwrap();
    d.confirm_both();
    d.report(Side::B).unwrap();
    d.order(Side::B, "a2").unwrap();
    d.confirm_both();
    d.report(Side::B).unwrap();
    assert_eq!(d.ship_planets(Side::A), vec![None], "arrange: a lost every world and its ship has no planet");
    assert!(d.owner("n1").is_none(), "arrange: a neutral world keeps the campaign going");
    let ended = d.confirm(Side::A);
    assert!(ended.is_ok(), "a side with only an unplaced ship cannot end its turn: {ended:?}");
    d.confirm(Side::B).unwrap();
    assert_eq!(d.campaign.turn().number, 4, "the untimed turn never resolves");
}

/// Fleet votes are for teammates, not the commander.
#[test]
fn the_commander_cannot_cast_a_fleet_vote() {
    let mut d = crowded(json!({}));
    let ship = d.only_ship(Side::A);
    assert_eq!(
        d.player(0, Command::FleetVote { ship, to: planet("a2") }),
        Err(Reject::CommanderCannot),
        "the commander cast a fleet vote"
    );
}

/// Fleet votes close when the side ends its turn.
#[test]
fn a_fleet_vote_is_refused_after_the_side_ended_its_turn() {
    let mut d = crowded(json!({}));
    let ship = d.only_ship(Side::A);
    d.confirm(Side::A).unwrap();
    assert_eq!(
        d.player(2, Command::FleetVote { ship, to: planet("a2") }),
        Err(Reject::TurnEnded),
        "a fleet vote after End turn"
    );
}

/// A fleet vote cannot target a planet a friendly ship holds.
#[test]
fn a_fleet_vote_onto_a_planet_a_friendly_ship_holds_is_refused() {
    let mut d = crowded(json!({ "gameplay": { "startingUnits": 10 } }));
    d.ok(0, Command::BuyShip { planet: planet("a2") });
    let ship = d.campaign.board().fleet(Side::A).ships()[0].id;
    let before = d.campaign.clone();
    assert!(d.player(2, Command::FleetVote { ship, to: planet("a2") }).is_err(), "a fleet vote onto a friendly ship");
    assert_eq!(d.campaign, before);
}

/// A host pause taken while the clock waits for players stays after they return.
#[test]
fn a_host_pause_during_a_wait_for_players_survives_their_return() {
    let mut d = started(json!({}));
    d.presence(1, false);
    d.ok(0, Command::PauseClock);
    d.presence(1, true);
    assert!(deadline(&d).is_none(), "the players' return undid the host's pause");
    assert!(remaining(&d).is_some());
}