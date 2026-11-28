//! Ported spec (server/src/runtime/kyberEvents.spec): turning plugin match events into battle reports.

#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

use std::collections::BTreeMap;

use gc_battle::{Armed, Outcome, from_log_line, interpret, parse};
use gc_content::Side;
use gc_domain::{Command, PlayerId};
use serde_json::{Value, json};
use support::{Driver, Options};

/// The armed match: team 1 is side a, team 2 is side b.
fn armed() -> Armed {
    Armed { match_key: "match-1".into(), secret: "s3cret".into(), teams: BTreeMap::from([(1, Side::A), (2, Side::B)]) }
}

/// A lobby where seat 0 is Ada (Kyber user 42) and seat 1 is Ben.
fn roster_driver() -> Driver {
    let mut d = Driver::lobby(&Options::default());
    d.ok(0, Command::SetKyberIdentity { user_id: "42".into(), persona: "Ada".into() });
    d
}

/// A match-end body won by `team` with the given player lines.
fn end(team: Option<u32>, players: &Value) -> Value {
    json!({ "kind": "match-end", "matchKey": "match-1", "winnerTeam": team, "tie": false, "players": players })
}

/// Interprets a JSON body against the roster.
fn outcome(d: &Driver, body: &Value) -> Outcome {
    interpret(&parse(&body.to_string()).unwrap(), &armed(), d.campaign.roster())
}

/// The seats in a result.
fn seats(outcome: &Outcome) -> Vec<u32> {
    match outcome {
        Outcome::Result { report, .. } => report.players.iter().map(|row| row.player.get()).collect(),
        other => panic!("not a result: {other:?}"),
    }
}

#[test]
fn a_match_end_maps_the_winning_kyber_team_through_the_armed_table() {
    let d = roster_driver();
    assert!(matches!(outcome(&d, &end(Some(1), &json!([]))), Outcome::Result { winner: Side::A, .. }));
    assert!(matches!(outcome(&d, &end(Some(2), &json!([]))), Outcome::Result { winner: Side::B, .. }));
}

#[test]
fn a_tie_or_an_unknown_team_has_no_winner() {
    let d = roster_driver();
    let mut tie = end(Some(1), &json!([]));
    tie["tie"] = json!(true);
    assert_eq!(outcome(&d, &tie), Outcome::NoWinner);
    assert_eq!(outcome(&d, &end(Some(3), &json!([]))), Outcome::NoWinner);
    assert_eq!(outcome(&d, &end(None, &json!([]))), Outcome::NoWinner);
}

#[test]
fn a_stats_event_never_ends_the_battle() {
    let d = roster_driver();
    let mut stats = end(Some(1), &json!([]));
    stats["kind"] = json!("stats");
    assert_eq!(outcome(&d, &stats), Outcome::Stats);
}

#[test]
fn malformed_bodies_do_not_parse() {
    let bodies = [
        json!("match-end"),
        json!(null),
        json!({ "kind": "match-start", "matchKey": "k", "players": [] }),
        json!({ "kind": "match-end", "matchKey": "k" }),
        json!({ "kind": "match-end", "matchKey": "k", "players": [{ "personaName": "A", "eliminations": -1, "deaths": 0 }] }),
        json!({ "kind": "match-end", "matchKey": "k", "winnerTeam": 1.5, "players": [] }),
    ];
    for body in bodies {
        assert!(parse(&body.to_string()).is_err(), "{body}");
    }
}

#[test]
fn bots_and_players_who_match_no_seat_are_dropped() {
    let d = roster_driver();
    let lines = json!([
        { "personaName": "Ada", "kyberUserId": "42", "eliminations": 1, "deaths": 0 },
        { "personaName": "Ada", "eliminations": 9, "deaths": 0, "isBot": true },
        { "personaName": "Stranger", "eliminations": 1, "deaths": 0 },
    ]);
    assert_eq!(seats(&outcome(&d, &end(Some(1), &lines))), vec![0]);
}

#[test]
fn the_kyber_user_id_wins_over_a_persona_name_another_seat_uses() {
    let d = roster_driver();
    let lines = json!([{ "personaName": "P1", "kyberUserId": "42", "eliminations": 1, "deaths": 0 }]);
    assert_eq!(seats(&outcome(&d, &end(Some(1), &lines))), vec![0]);
}

#[test]
fn a_persona_name_matches_a_seat_name_case_insensitively_when_nothing_exact_matches() {
    let d = roster_driver();
    let lines = json!([{ "personaName": "p1", "eliminations": 1, "deaths": 0 }]);
    assert_eq!(seats(&outcome(&d, &end(Some(1), &lines))), vec![1]);
}

#[test]
fn a_plugin_sent_seat_id_is_used_only_when_that_seat_exists() {
    let d = roster_driver();
    let lines = json!([
        { "personaName": "Nobody", "playerID": "__proto__", "eliminations": 1, "deaths": 0 },
        { "personaName": "Nobody2", "playerID": "9", "eliminations": 1, "deaths": 0 },
        { "personaName": "Nobody3", "playerID": "1", "eliminations": 1, "deaths": 0 },
    ]);
    assert_eq!(seats(&outcome(&d, &end(Some(1), &lines))), vec![1]);
}

#[test]
fn stats_and_consumed_stock_are_forwarded() {
    let d = roster_driver();
    let mut body = end(Some(2), &json!([{ "personaName": "Ada", "kyberUserId": "42", "kills": 11, "assists": 4, "eliminations": 15, "deaths": 3, "score": 4200, "placement": 2 }]));
    body["durationSeconds"] = json!(325);
    body["reinforcementsUsed"] = json!({ "a": { "death": 2 } });
    let Outcome::Result { winner, report } = outcome(&d, &body) else { panic!("no result") };
    assert_eq!(winner, Side::B);
    assert_eq!(report.duration_seconds, Some(325.0));
    assert_eq!(report.used[Side::A].get("death"), Some(&2));
    let row = &report.players[0];
    assert_eq!((row.player, row.kills, row.assists, row.eliminations, row.deaths, row.score, row.placement), (PlayerId::new(0), Some(11), Some(4), 15, 3, Some(4200), Some(2)));
}

#[test]
fn a_log_line_carries_the_event_after_the_marker() {
    let body = end(Some(1), &json!([])).to_string();
    assert_eq!(from_log_line(&format!("[plugin] GC_EVENT {body}")), Some(body.as_str()));
    assert_eq!(from_log_line(&body), None);
}
