//! Self-play ladder: each difficulty level must beat the one below it, and padawan must beat the old planner.
//!
//! Battles are a seeded coin flip, so these measure strategy on the galaxy map only, not shop spending. Under the
//! capital rule a coin-flip race to the capital decides most campaigns, so that setup is reported, not asserted.

#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

mod arena;

use arena::{Commander, Record, Setup, series};
use gc_domain::BotDifficulty;

/// The shipped 20-planet galaxy under the default win rule.
const CLASSIC: Setup = Setup { galaxy: "classic", win: "all-planets" };
/// The 57-world Large galaxy, a test-only fixture since it stopped shipping.
const FULL_GALAXY_LARGE: Setup = Setup { galaxy: "full-galaxy-large", win: "all-planets" };
/// The classic galaxy under the capital rule.
const CLASSIC_CAPITAL: Setup = Setup { galaxy: "classic", win: "capital" };

const PADAWAN: Commander = Commander::Ai(BotDifficulty::Padawan);
const KNIGHT: Commander = Commander::Ai(BotDifficulty::Knight);
const MASTER: Commander = Commander::Ai(BotDifficulty::Master);

/// Prints one series line for the report.
fn report(name: &str, setup: Setup, record: Record) {
    let Record { wins, losses, draws, finished } = record;
    println!("{name:<20} {:<10} {:<11} {wins:>2}-{losses:<2} draws {draws:<2} finished {finished:<2} score {:.2}", setup.galaxy, setup.win, record.score());
}

#[test]
fn knight_beats_the_old_planner_on_the_large_galaxy() {
    let record = series(FULL_GALAXY_LARGE, KNIGHT, Commander::Legacy, 4);
    assert!(record.wins >= 3, "knight vs legacy: {record:?}");
}

#[test]
#[ignore = "long self-play report; run with --release -- --ignored --nocapture"]
fn difficulty_ladder() {
    let games = 40;
    for setup in [CLASSIC, FULL_GALAXY_LARGE, CLASSIC_CAPITAL] {
        let rows = [
            ("knight vs legacy", series(setup, KNIGHT, Commander::Legacy, games)),
            ("padawan vs legacy", series(setup, PADAWAN, Commander::Legacy, games)),
            ("knight vs padawan", series(setup, KNIGHT, PADAWAN, games)),
            ("master vs knight", series(setup, MASTER, KNIGHT, games)),
            ("master vs padawan", series(setup, MASTER, PADAWAN, games)),
        ];
        for (name, record) in rows {
            report(name, setup, record);
            let measured = setup.win == "all-planets";
            assert!(!measured || record.score() > 0.5, "{name} on {setup:?}: {record:?}");
        }
    }
}
