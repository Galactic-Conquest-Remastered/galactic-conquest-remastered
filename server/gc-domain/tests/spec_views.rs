//! Ported spec (server/src/game/spec/views + connectionHealth): view secrecy and link-health thresholds.

mod support;

use gc_content::{PerSide, PlanetId, Side};
use gc_domain::{CampaignView, Command, HealthStatus, MyVote, PlayerId, Signal, Viewer, classify};
use serde_json::{Value, json};
use support::{Driver, Options, seat};

/// 4v4 with 0 commanding a and 1 commanding b.
fn teams(gameplay: &Value) -> Driver {
    let seats = (0..8)
        .map(|id| seat(id, if id % 2 == 0 { Side::A } else { Side::B }))
        .collect();
    let mut d = Driver::lobby(&Options {
        seats,
        settings: json!({ "gameplay": gameplay }),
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

/// The view of seat `id`.
fn view(d: &Driver, id: u32) -> CampaignView {
    d.campaign.view(Viewer::Seat(PlayerId::new(id)), d.now())
}

/// Every JSON object key in a value.
fn keys(value: &Value, out: &mut Vec<String>) {
    match value {
        Value::Object(map) => {
            for (key, inner) in map {
                out.push(key.clone());
                keys(inner, out);
            }
        }
        Value::Array(items) => items.iter().for_each(|item| keys(item, out)),
        _ => {}
    }
}

#[test]
fn a_player_sees_their_own_turn_vote_and_shop_votes_but_the_enemy_sees_neither() {
    let mut d = teams(&json!({}));
    d.ok(2, Command::HoldVote { hold: Some(true) });
    d.ok(
        4,
        Command::ShopVote {
            item: Driver::slug("rebel-rocket-trooper"),
        },
    );
    assert_eq!(view(&d, 2).my_vote, Some(MyVote::Hold));
    assert_eq!(view(&d, 4).fleets[Side::A].hold_votes.voted, 1);
    assert_eq!(
        view(&d, 4).shop.unwrap().my_vote,
        Some(Driver::slug("rebel-rocket-trooper"))
    );
    let enemy = view(&d, 1);
    assert_eq!(enemy.fleets[Side::A].hold_votes.voted, 0);
    assert_eq!(enemy.my_vote, None);
    assert_eq!(
        enemy.shop.unwrap().side,
        Side::B,
        "the enemy only gets its own shop"
    );
}

#[test]
fn a_voter_sees_only_their_own_ballot_teammates_see_live_counts_and_the_enemy_sees_no_election() {
    let mut d = teams(&json!({}));
    d.ok(2, Command::CallElection);
    for id in [2, 4, 6] {
        d.ok(id, Command::Stand);
    }
    d.ok(
        4,
        Command::CastBallot {
            candidate: PlayerId::new(2),
        },
    );
    assert_eq!(
        view(&d, 4).election.unwrap().my_ballot,
        Some(PlayerId::new(2))
    );
    assert_eq!(view(&d, 2).election.unwrap().my_ballot, None);
    let counts: Vec<_> = view(&d, 2)
        .election
        .unwrap()
        .candidates
        .iter()
        .map(|candidate| (candidate.id.get(), candidate.votes_visible))
        .collect();
    assert_eq!(counts, vec![(0, Some(0)), (2, Some(1)), (4, Some(0)), (6, Some(0))]);
    let enemy = serde_json::to_value(view(&d, 1)).unwrap();
    assert_eq!(
        enemy["election"]["status"], "idle",
        "the enemy only sees its own side's election"
    );
}

#[test]
fn building_a_view_never_changes_the_campaign() {
    let mut d = teams(&json!({}));
    d.ok(2, Command::HoldVote { hold: Some(true) });
    let before = d.campaign.clone();
    let _ = view(&d, 1);
    let _ = d.campaign.view(Viewer::Spectator, d.now());
    assert_eq!(d.campaign, before);
}

#[test]
fn during_planning_the_enemy_sees_no_order_on_a_sides_ships() {
    let mut d = teams(&json!({}));
    d.order(Side::A, "a2").unwrap();
    assert_eq!(
        view(&d, 2).fleets[Side::A].ships[0].order,
        Some(PlanetId::new("a2"))
    );
    assert_eq!(view(&d, 1).fleets[Side::A].ships[0].order, None);
    assert_eq!(
        d.campaign.view(Viewer::Spectator, d.now()).fleets[Side::A].ships[0].order,
        None
    );
}

#[test]
fn a_hull_bought_this_turn_is_hidden_from_the_enemy_until_resolution_reaches_it() {
    let mut d = teams(&json!({ "startingUnits": 10 }));
    d.ok(
        0,
        Command::BuyShip {
            planet: PlanetId::new("a2"),
        },
    );
    assert_eq!(view(&d, 2).fleets[Side::A].ships.len(), 2);
    assert_eq!(view(&d, 1).fleets[Side::A].ships.len(), 1);
    d.confirm_both();
    assert_eq!(view(&d, 1).fleets[Side::A].ships.len(), 2);
}

#[test]
fn a_hull_bought_by_the_second_mover_stays_hidden_while_the_first_movers_battle_runs() {
    let mut d = teams(&json!({ "startingUnits": 10 }));
    d.ok(
        1,
        Command::BuyShip {
            planet: PlanetId::new("b2"),
        },
    );
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    assert!(
        view(&d, 0).fleets[Side::B]
            .ships
            .iter()
            .all(|ship| ship.planet != Some(PlanetId::new("b2")))
    );
}

#[test]
fn neither_the_view_nor_a_spectator_view_carries_a_credential_like_key() {
    let d = teams(&json!({}));
    for value in [
        serde_json::to_value(view(&d, 0)).unwrap(),
        serde_json::to_value(d.campaign.view(Viewer::Spectator, d.now())).unwrap(),
    ] {
        let mut found = Vec::new();
        keys(&value, &mut found);
        for banned in [
            "password",
            "credentials",
            "secret",
            "token",
            "nonce",
            "joinPassword",
        ] {
            assert!(!found.iter().any(|key| key == banned), "{banned} in a view");
        }
    }
}

/// Classifies an open socket with a round trip and heartbeat age.
fn live(rtt: Option<u32>, age: Option<u64>) -> HealthStatus {
    classify(Signal {
        socket_open: true,
        rtt_ms: rtt,
        heartbeat_age_ms: age,
        grace: None,
    })
}

#[test]
fn ping_thresholds_are_degraded_at_180_ms() {
    assert_eq!(live(Some(179), Some(0)), HealthStatus::Good);
    assert_eq!(live(Some(180), Some(0)), HealthStatus::Degraded);
    assert_eq!(live(Some(400), Some(0)), HealthStatus::Degraded);
}

#[test]
fn heartbeat_age_thresholds_are_4500_6500_and_15000_ms() {
    let cases = [
        (4_499, HealthStatus::Good),
        (4_500, HealthStatus::Degraded),
        (6_499, HealthStatus::Degraded),
        (6_500, HealthStatus::Losing),
        (14_999, HealthStatus::Losing),
        (15_000, HealthStatus::Disconnected),
    ];
    for (age, status) in cases {
        assert_eq!(live(None, Some(age)), status, "{age}");
    }
    assert_eq!(live(None, None), HealthStatus::Good);
}

#[test]
fn a_closed_socket_is_losing_inside_grace_and_disconnected_at_its_end() {
    let closed = |elapsed| {
        classify(Signal {
            socket_open: false,
            rtt_ms: Some(10),
            heartbeat_age_ms: Some(0),
            grace: Some((elapsed, 5_000)),
        })
    };
    assert_eq!(closed(4_999), HealthStatus::Losing);
    assert_eq!(closed(5_000), HealthStatus::Disconnected);
    assert_eq!(
        classify(Signal {
            socket_open: false,
            rtt_ms: None,
            heartbeat_age_ms: None,
            grace: None
        }),
        HealthStatus::Disconnected
    );
}

#[test]
fn a_commander_viewer_sees_the_board_its_sides_seats_see() {
    let mut d = teams(&json!({ "startingUnits": 10 }));
    d.order(Side::A, "bcap").unwrap();
    d.ok(
        0,
        Command::BuyShip {
            planet: PlanetId::new("a2"),
        },
    );
    let seat = serde_json::to_value(view(&d, 1)).unwrap();
    let commander =
        serde_json::to_value(d.campaign.view(Viewer::Commander(Side::B), d.now())).unwrap();
    for field in ["planets", "fleets", "treasury", "stock"] {
        assert_eq!(
            commander[field], seat[field],
            "{field} matches a b seat's view"
        );
    }
    assert_eq!(
        commander["fleets"]["a"]["ships"].as_array().map(Vec::len),
        Some(1),
        "a's new hull stays hidden"
    );
    assert!(
        commander["fleets"]["a"]["ships"][0]["order"].is_null(),
        "a's order stays hidden"
    );
    assert!(
        commander["shop"].is_object(),
        "the commander sees its own shop"
    );
}

/// Seat and AI commander views hide the enemy treasury and stock.
#[test]
fn a_side_b_seat_and_the_side_b_commander_view_carry_no_side_a_treasury_or_stock() {
    let mut d = teams(&json!({ "startingUnits": 10 }));
    d.ok(0, Command::BuyItem { item: Driver::slug("rebel-rocket-trooper") });
    let views = [
        ("a b seat", serde_json::to_value(view(&d, 1)).unwrap()),
        ("the b commander", serde_json::to_value(d.campaign.view(Viewer::Commander(Side::B), d.now())).unwrap()),
    ];
    for (who, value) in views {
        assert!(value["treasury"]["a"].is_null(), "{who} sees a's treasury");
        assert!(value["stock"]["a"].is_null(), "{who} sees a's stock");
    }
}