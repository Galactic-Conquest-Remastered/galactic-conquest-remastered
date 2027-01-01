//! AI income: in singleplayer every AI side earns the `aiIncomePercent` setting of each battle credit; its starting
//! treasury is not multiplied, and from `HIGH_AI_INCOME_PERCENT` it waits two full turns between ship purchases.

mod support;

use gc_content::{PlanetId, Side};
use gc_domain::{Actor, Command, HIGH_AI_INCOME_PERCENT, Reject};
use serde_json::{Value, json};
use support::{Driver, Options, seat};

/// A singleplayer campaign: the human on `a`, the AI on `b`, with the given settings.
fn singleplayer(settings: Value) -> Driver {
    Driver::started(&Options {
        seats: vec![seat(0, Side::A)],
        play: gc_domain::Play::Singleplayer,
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
fn the_ai_starts_with_the_usual_treasury_at_every_income() {
    let usual = singleplayer(json!({ "aiIncomePercent": 100 }));
    for percent in [250, 350, 500] {
        let richer = singleplayer(json!({ "aiIncomePercent": percent }));
        assert_eq!(richer.credits(Side::B), usual.credits(Side::B), "{percent}%: no head start");
        assert_eq!(richer.credits(Side::A), usual.credits(Side::A), "{percent}%: the human starts as usual");
    }
}

#[test]
fn the_ai_earns_its_percent_of_what_a_human_earns_for_the_same_battle() {
    let (_, ai) = ai_ground_battle(&mut singleplayer(json!({ "aiIncomePercent": 200 })), Side::B);
    let mut humans = Driver::started(&Options { seats: vec![seat(0, Side::A), seat(1, Side::B)], ..Options::default() });
    humans.order(Side::B, "acap").unwrap();
    humans.order(Side::A, "a2").unwrap();
    let before = humans.credits(Side::B);
    humans.confirm_both();
    humans.report(Side::B).unwrap();
    let human = humans.credits(Side::B) - before;
    assert!(human > 0, "the human is paid for taking the capital");
    assert_eq!(ai, human * 2);
}

/// The pay at `percent` for a battle an AI on 200% was paid `doubled` for: the same base, rounded down.
fn pay_at(doubled: u64, percent: u64) -> u64 {
    doubled / 2 * percent / 100
}

#[test]
fn the_ai_income_setting_scales_the_ais_battle_credits_and_not_the_humans() {
    let (human, doubled) = ai_ground_battle(&mut singleplayer(json!({ "aiIncomePercent": 200 })), Side::B);
    assert!(doubled > 0, "the AI is paid for taking the capital");
    assert!(human > 0, "losing a planet pays the loss reward");
    for percent in [100, 250, 350, 500] {
        let (player, ai) = ai_ground_battle(&mut singleplayer(json!({ "aiIncomePercent": percent })), Side::B);
        assert_eq!(ai, pay_at(doubled, percent), "{percent}%");
        assert_eq!(player, human, "{percent}%");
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
fn the_ai_income_setting_applies_when_the_ai_holds_its_world() {
    let holds = |percent: u32| human_attacks_b2(&mut singleplayer(json!({ "aiIncomePercent": percent, "gameplay": { "defendReward": 1 } })), Side::B);
    let doubled = holds(200);
    assert!(doubled > 0, "holding a world pays its defence share");
    assert_eq!(holds(350), pay_at(doubled, 350));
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
fn a_high_income_ai_waits_two_full_turns_after_buying_a_ship() {
    let mut d = singleplayer(json!({ "aiIncomePercent": HIGH_AI_INCOME_PERCENT, "gameplay": { "startingUnits": 20, "maxShips": 3 } }));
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
fn an_ai_below_the_high_income_has_no_ship_cooldown() {
    let mut d = singleplayer(json!({ "aiIncomePercent": HIGH_AI_INCOME_PERCENT - 50, "gameplay": { "startingUnits": 20 } }));
    ai_buys_ship(&mut d).unwrap();
    assert_eq!(d.campaign.next_ship_turn(Side::B), None);
    assert_ne!(ai_buys_ship(&mut d), Err(Reject::ShipCooldown));
}

#[test]
fn a_respawned_last_ship_starts_no_ship_cooldown() {
    let mut d = singleplayer(json!({ "aiIncomePercent": HIGH_AI_INCOME_PERCENT, "gameplay": { "startingUnits": 20, "respawnTurns": 0 } }));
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
fn a_high_income_ai_sees_its_ship_cooldown_in_its_view_and_the_human_does_not() {
    let mut d = singleplayer(json!({ "aiIncomePercent": HIGH_AI_INCOME_PERCENT, "gameplay": { "startingUnits": 20 } }));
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
fn the_host_cannot_set_bot_aim_or_ai_income_out_of_range() {
    let outside = [json!({ "botAim": 7 }), json!({ "enemyBotAim": 7 }), json!({ "aiIncomePercent": 50 }), json!({ "aiIncomePercent": 550 })];
    for patch in outside {
        let mut lobby = Driver::lobby(&Options::default());
        let refused = lobby.player(0, Command::EditSettings { patch: patch.as_object().cloned().unwrap() });
        assert!(matches!(refused, Err(Reject::BadSettings(_))), "{patch}: {refused:?}");
    }
}

#[test]
fn a_running_campaign_takes_new_bot_aims_and_ai_income_and_pays_the_new_rate() {
    let (_, doubled) = ai_ground_battle(&mut singleplayer(json!({ "aiIncomePercent": 200 })), Side::B);
    let mut d = singleplayer(json!({ "aiIncomePercent": 200 }));
    let patch = json!({ "botAim": 1, "enemyBotAim": 5, "aiIncomePercent": 400 });
    d.ok(0, Command::EditSettings { patch: patch.as_object().cloned().unwrap() });
    let settings = &d.campaign.meta().settings;
    assert_eq!((settings.bot_aim, settings.enemy_bot_aim, settings.ai_income_percent), (1, 5, 400));
    let (_, ai) = ai_ground_battle(&mut d, Side::B);
    assert_eq!(ai, pay_at(doubled, 400));
}
