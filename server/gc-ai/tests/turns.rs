//! The AI plays full turns against a human through the real rules.

#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

use gc_content::Side;
use gc_domain::{Actor, Command, Cx, PhaseName};
use rand::SeedableRng;
use rand_chacha::ChaCha8Rng;
use support::{Driver, Options, seat};

/// A singleplayer campaign: one human on side `a`, the AI on side `b`.
fn singleplayer(seed: u64) -> Driver {
    let options = Options {
        seats: vec![seat(0, Side::A)],
        play: gc_domain::Play::Singleplayer,
        settings: serde_json::json!({ "gameplay": { "startingUnits": 5 } }),
        seed,
        ..Options::default()
    };
    Driver::started(&options)
}

/// The AI's planned turn on side `b` with a seeded random source.
fn planned(driver: &Driver, seed: u64) -> Vec<Command> {
    let content = support::content();
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let mut cx = Cx { now: driver.now(), rng: &mut rng, content: &content };
    gc_ai::plan_turn(&driver.campaign, Side::B, &mut cx)
}

/// Plans and applies the AI's turn on side `b`.
fn ai_turn(driver: &mut Driver, seed: u64) {
    let commands = planned(driver, seed);
    assert_eq!(commands.last(), Some(&Command::ConfirmTurn));
    for command in commands {
        driver.send(Actor::Ai(Side::B), command).unwrap();
    }
}

#[test]
fn every_planned_command_applies_and_the_turn_resolves() {
    for seed in 0..12 {
        let mut driver = singleplayer(seed);
        ai_turn(&mut driver, seed);
        assert!(driver.campaign.orders(Side::B).done());
        driver.confirm(Side::A).unwrap();
        let resolved = driver.campaign.turn().number == 2 || driver.phase() == PhaseName::Battle;
        assert!(resolved, "seed {seed}: planning ended in a battle or the next turn");
    }
}

#[test]
fn the_plan_ignores_the_humans_hidden_order() {
    let mut driver = singleplayer(3);
    let before = planned(&driver, 3);
    driver.order(Side::A, "a2").unwrap();
    assert_eq!(planned(&driver, 3), before);
}

#[test]
fn the_ai_survives_many_turns_with_battles_resolved_for_it() {
    for seed in [7, 8, 9] {
        play_thirty_turns(singleplayer(seed));
    }
}

/// Plays up to thirty turns: the AI plans, the human confirms, and the human wins every battle.
fn play_thirty_turns(mut driver: Driver) {
    for turn in 0..30 {
        match driver.phase() {
            PhaseName::Planning => {
                ai_turn(&mut driver, turn);
                if driver.phase() == PhaseName::Planning {
                    driver.confirm(Side::A).unwrap();
                }
            }
            PhaseName::Battle => {
                driver.report(Side::A).unwrap();
            }
            _ => break,
        }
    }
}

#[test]
fn the_ai_cannot_command_a_side_with_a_human() {
    let mut driver = singleplayer(1);
    assert!(driver.send(Actor::Ai(Side::A), Command::ConfirmTurn).is_err());
}
