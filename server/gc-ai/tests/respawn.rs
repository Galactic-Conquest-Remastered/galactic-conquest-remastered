//! The AI side sits out its respawn turns: it plans no move, ends its turn, and plays on when the ship is back.

#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

use gc_content::{PlanetId, Side};
use gc_domain::{Actor, Command, Cx, Millis};
use rand::SeedableRng;
use rand_chacha::ChaCha8Rng;
use serde_json::json;
use support::{Driver, Options, START, content, seat};

#[test]
fn an_ai_with_a_waiting_ship_ends_its_turn_without_moving() {
    let mut d = Driver::started(&Options {
        seats: vec![seat(0, Side::A)],
        play: gc_domain::Play::Singleplayer,
        settings: json!({ "gameplay": { "respawnTurns": 2, "startingUnits": 10 } }),
        ..Options::default()
    });
    let ship = d.only_ship(Side::B);
    d.send(Actor::Ai(Side::B), Command::SetOrder { ship, to: PlanetId::new("acap") }).unwrap();
    d.send(Actor::Ai(Side::B), Command::ConfirmTurn).unwrap();
    d.order(Side::A, "a2").unwrap();
    d.confirm(Side::A).unwrap();
    d.report(Side::A).unwrap();

    let content = content();
    let mut rng = ChaCha8Rng::seed_from_u64(3);
    for turn in [2, 3] {
        assert!(d.campaign.board().fleet(Side::B).waiting().is_some(), "turn {turn}");
        let commands = {
            let mut cx = Cx { now: Millis::new(START), rng: &mut rng, content: &content };
            gc_ai::plan_turn(&d.campaign, Side::B, &mut cx)
        };
        assert!(!commands.iter().any(|command| matches!(command, Command::SetOrder { .. })), "{commands:?}");
        assert_eq!(commands.last(), Some(&Command::ConfirmTurn));
        for command in commands {
            d.send(Actor::Ai(Side::B), command).unwrap();
        }
        d.confirm(Side::A).unwrap();
    }
    assert_eq!(d.campaign.turn().number, 4);
    assert!(d.campaign.board().fleet(Side::B).waiting().is_none());
    assert!(d.campaign.board().fleet(Side::B).has_ship_on_board());
}
