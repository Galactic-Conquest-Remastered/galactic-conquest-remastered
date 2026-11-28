//! Lua-to-Rust contract: the plugin's real event bodies (written by kyber-plugin/tests/review_test.lua) parse here.

#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

use std::collections::BTreeMap;
use std::path::PathBuf;

use gc_battle::{Armed, Outcome, interpret, parse};
use gc_content::Side;
use support::{Driver, Options};

/// The base plugin scenario's teams: team 1 is side a, team 2 is side b.
fn armed() -> Armed {
    Armed { match_key: "match:endor:ground:1:0".into(), secret: "s3cret".into(), teams: BTreeMap::from([(1, Side::A), (2, Side::B)]) }
}

/// One committed plugin fixture's text.
fn fixture(name: &str) -> String {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/plugin").join(format!("{name}.json"));
    std::fs::read_to_string(&path).unwrap_or_else(|_| panic!("missing plugin fixture {}", path.display()))
}

/// The outcome of a fixture for a plain lobby roster.
fn outcome(name: &str) -> Outcome {
    let event = parse(&fixture(name)).unwrap_or_else(|error| panic!("plugin body {name} does not parse: {error}"));
    let d = Driver::lobby(&Options::default());
    interpret(&event, &armed(), d.campaign.roster())
}

#[test]
/// A normal human win parses and maps team 1 to side a.
fn a_normal_plugin_win_parses_and_names_the_winner() {
    assert!(matches!(outcome("normal-win"), Outcome::Result { winner: Side::A, .. }));
}

#[test]
/// A shop-off match (empty ledgers) still parses.
fn a_shop_off_plugin_body_with_empty_ledgers_parses() {
    let event = parse(&fixture("shop-off"));
    assert!(event.is_ok(), "shop-off body with empty ledgers rejected: {:?}", event.err());
}

#[test]
/// A bot side that outscores the humans wins.
fn a_bot_side_that_outscores_the_humans_wins() {
    assert!(matches!(outcome("bots-win"), Outcome::Result { winner: Side::B, .. }), "bot score ignored in the winner");
}

#[test]
/// A scoreless match is a tie with no winner.
fn a_scoreless_plugin_match_is_a_tie() {
    assert_eq!(outcome("tie"), Outcome::NoWinner);
}

#[test]
/// An aborted match parses as its own kind.
fn an_aborted_plugin_match_parses_as_an_abort() {
    let event = parse(&fixture("abort")).unwrap_or_else(|error| panic!("abort body does not parse: {error}"));
    assert_eq!(serde_json::to_value(event.kind).unwrap(), "match-abort", "abort parsed as another kind");
}
