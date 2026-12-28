//! Cruel AI: in singleplayer every AI side earns `AI_CREDIT_PERCENT` of each battle credit, and the cruel AI
//! `CRUEL_AI_CREDIT_PERCENT` at every difficulty; its starting treasury is not multiplied, and it waits two full turns
//! between ship purchases.

mod support;

use gc_content::{PlanetId, Side};
use gc_domain::{AI_CREDIT_PERCENT, Actor, CRUEL_AI_CREDIT_PERCENT, Command, Reject};
use serde_json::{Value, json};
use support::{Driver, Options, seat};

/// A singleplayer campaign: the human on `a`, the AI on `b`, with the given settings.
fn singleplayer(settings: Value) -> Driver {
    Driver::started(&Options {
        seats: vec![seat(0, Side::A)],
        singleplayer: true,
        settings,
        ..Options::default()
    })
}

/// The human steps its ship off the capital and the AI lands on it; the host reports `winner`.
/// Returns the credits each side gained from the battle.
fn ai_ground_battle(driver: &mut Driver, winner: Side) -> (u64, u64) {
    let ship = driver.campaign.board().fleet(Side::B).ships()[0].id;
    driver
        .send(
            Actor::Ai(Side::B),
            Command::SetOrder {
                ship,
                to: PlanetId::new("acap"),
            },
        )
        .unwrap();
    driver
        .send(Actor::Ai(Side::B), Command::ConfirmTurn)
        .unwrap();
    driver.order(Side::A, "a2").unwrap();
    let before = (driver.credits(Side::A), driver.credits(Side::B));
    driver.confirm(Side::A).unwrap();
    driver.report(winner).unwrap();
    (
        driver.credits(Side::A) - before.0,
        driver.credits(Side::B) - before.1,
    )
}

#[test]
fn the_cruel_ai_starts_with_the_usual_treasury_at_every_difficulty() {
    for level in ["padawan", "knight", "master"] {
        let normal = singleplayer(json!({ "botDifficulty": level }));
        let cruel = singleplayer(json!({ "botDifficulty": level, "cruelAi": true }));
        assert_eq!(
            cruel.credits(Side::B),
            normal.credits(Side::B),
            "{level}: no head start"
        );
        assert_eq!(
            cruel.credits(Side::A),
            normal.credits(Side::A),
            "{level}: the human starts as usual"
        );
    }
}

#[test]
fn the_ai_earns_its_percent_of_what_a_human_earns_for_the_same_battle() {
    let (_, ai) = ai_ground_battle(&mut singleplayer(json!({})), Side::B);
    let mut humans = Driver::started(&Options { seats: vec![seat(0, Side::A), seat(1, Side::B)], ..Options::default() });
    humans.order(Side::B, "acap").unwrap();
    humans.order(Side::A, "a2").unwrap();
    let before = humans.credits(Side::B);
    humans.confirm_both();
    humans.report(Side::B).unwrap();
    let human = humans.credits(Side::B) - before;
    assert!(human > 0, "the human is paid for taking the capital");
    assert_eq!(ai, human * AI_CREDIT_PERCENT / 100);
}

/// The cruel AI's pay for a battle the usual AI was paid `ai` for: the same base at the cruel percent, rounded down.
fn cruel_pay(ai: u64) -> u64 {
    ai * 100 / AI_CREDIT_PERCENT * CRUEL_AI_CREDIT_PERCENT / 100
}

#[test]
fn the_cruel_ai_earns_its_percent_on_battle_credits_at_every_difficulty_and_the_human_does_not() {
    for level in ["padawan", "knight", "master"] {
        let (human, ai) = ai_ground_battle(&mut singleplayer(json!({ "botDifficulty": level })), Side::B);
        let (cruel_human, cruel_ai) = ai_ground_battle(&mut singleplayer(json!({ "botDifficulty": level, "cruelAi": true })), Side::B);
        assert!(ai > 0, "{level}: the AI is paid for taking the capital");
        assert_eq!(ai * 100 % AI_CREDIT_PERCENT, 0, "{level}: the usual AI earns a whole multiple of the base");
        assert!(human > 0, "{level}: losing a planet pays the loss reward");
        assert_eq!(cruel_ai, cruel_pay(ai), "{level}");
        assert_eq!(cruel_human, human, "{level}");
    }
}

/// The human walks acap -> a2 -> n1 -> b2 into the AI's world and the host reports `winner`.
/// Returns the credits the AI gained from the battle.
fn human_attacks_b2(driver: &mut Driver, winner: Side) -> u64 {
    for to in ["a2", "n1", "b2"] {
        driver.send(Actor::Ai(Side::B), Command::ConfirmTurn).unwrap();
        driver.order(Side::A, to).unwrap();
        driver.confirm(Side::A).unwrap();
    }
    let before = driver.credits(Side::B);
    driver.report(winner).unwrap();
    driver.credits(Side::B) - before
}

#[test]
fn the_cruel_ai_earns_its_percent_when_it_holds_its_world() {
    let gameplay = json!({ "defendReward": 1 });
    let ai = human_attacks_b2(&mut singleplayer(json!({ "botDifficulty": "master", "gameplay": gameplay })), Side::B);
    let cruel_ai =
        human_attacks_b2(&mut singleplayer(json!({ "botDifficulty": "master", "cruelAi": true, "gameplay": gameplay })), Side::B);
    assert!(ai > 0, "holding a world pays its defence share");
    assert_eq!(cruel_ai, cruel_pay(ai));
}

/// The AI buys a ship on the b2 shipyard.
fn ai_buys_ship(driver: &mut Driver) -> Result<Vec<gc_domain::Event>, Reject> {
    driver.send(
        Actor::Ai(Side::B),
        Command::BuyShip {
            planet: PlanetId::new("b2"),
        },
    )
}

/// Both sides end the turn with no moves.
fn quiet_turn(driver: &mut Driver) {
    driver
        .send(Actor::Ai(Side::B), Command::ConfirmTurn)
        .unwrap();
    driver.confirm(Side::A).unwrap();
}

#[test]
fn the_cruel_ai_waits_two_full_turns_after_buying_a_ship() {
    let mut d = singleplayer(json!({ "cruelAi": true, "gameplay": { "startingUnits": 20 } }));
    ai_buys_ship(&mut d).unwrap();
    assert_eq!(
        d.campaign.next_ship_turn(Side::B),
        Some(4),
        "bought on turn 1, free again on turn 4"
    );
    assert_eq!(ai_buys_ship(&mut d), Err(Reject::ShipCooldown), "turn 1");
    for turn in [2, 3] {
        quiet_turn(&mut d);
        assert_eq!(d.campaign.turn().number, turn);
        assert_eq!(
            ai_buys_ship(&mut d),
            Err(Reject::ShipCooldown),
            "turn {turn}"
        );
    }
    quiet_turn(&mut d);
    assert_eq!(d.campaign.next_ship_turn(Side::B), None);
    assert_ne!(ai_buys_ship(&mut d), Err(Reject::ShipCooldown), "turn 4");
    assert_eq!(
        d.campaign.next_ship_turn(Side::A),
        None,
        "the human has no cooldown"
    );
}

#[test]
fn a_normal_ai_has_no_ship_cooldown() {
    let mut d = singleplayer(json!({ "gameplay": { "startingUnits": 20 } }));
    ai_buys_ship(&mut d).unwrap();
    assert_eq!(d.campaign.next_ship_turn(Side::B), None);
    assert_ne!(ai_buys_ship(&mut d), Err(Reject::ShipCooldown));
}

#[test]
fn a_respawned_last_ship_starts_no_ship_cooldown() {
    let mut d = singleplayer(json!({ "cruelAi": true, "gameplay": { "startingUnits": 20 } }));
    ai_ground_battle(&mut d, Side::A);
    let ships = d.campaign.board().fleet(Side::B).ships();
    assert!(
        ships.len() == 1 && ships[0].regenerated_turn.is_some(),
        "the lost last ship respawned: {ships:?}"
    );
    assert_eq!(d.campaign.next_ship_turn(Side::B), None);
    assert_ne!(ai_buys_ship(&mut d), Err(Reject::ShipCooldown));
}

#[test]
fn the_cruel_ai_sees_its_ship_cooldown_in_its_view_and_the_human_does_not() {
    let mut d = singleplayer(json!({ "cruelAi": true, "gameplay": { "startingUnits": 20 } }));
    ai_buys_ship(&mut d).unwrap();
    let now = d.now();
    let own = d.campaign.view(gc_domain::Viewer::Commander(Side::B), now);
    assert_eq!(own.fleets[Side::B].next_ship_turn, Some(4));
    let human = d.campaign.view(gc_domain::Viewer::Commander(Side::A), now);
    assert_eq!(
        human.fleets[Side::B].next_ship_turn,
        None,
        "the enemy's cooldown stays hidden"
    );
}

#[test]
fn multiplayer_refuses_the_cruel_ai() {
    let mut lobby = Driver::lobby(&Options::default());
    let patch = json!({ "cruelAi": true }).as_object().cloned().unwrap();
    let refused = lobby.player(0, Command::EditSettings { patch });
    assert!(
        matches!(refused, Err(Reject::BadSettings(_))),
        "{refused:?}"
    );
}
