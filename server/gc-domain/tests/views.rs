//! View secrecy and derived values: what each viewer may and may not see.

mod support;

use gc_content::{PlanetId, Side};
use gc_domain::{Command, Event, MyVote, PlayerId, ShipId, Viewer};
use support::{Driver, Options, seat};

/// Two players per side with enough credits for a ship; seats 0 and 1 command.
fn crowded() -> Driver {
    let options = Options {
        seats: vec![
            seat(0, Side::A),
            seat(1, Side::B),
            seat(2, Side::A),
            seat(3, Side::B),
        ],
        settings: serde_json::json!({ "gameplay": { "startingUnits": 5 } }),
        ..Options::default()
    };
    Driver::started(&options)
}

#[test]
fn the_other_side_never_sees_planned_orders() {
    let mut driver = crowded();
    driver.order(Side::A, "a2").unwrap();
    let enemy = driver
        .campaign
        .view(Viewer::Seat(PlayerId::new(1)), driver.now());
    let own = driver
        .campaign
        .view(Viewer::Seat(PlayerId::new(2)), driver.now());
    assert_eq!(enemy.fleets[Side::A].ships[0].order, None);
    assert_eq!(
        own.fleets[Side::A].ships[0].order,
        Some(PlanetId::new("a2"))
    );
}

#[test]
fn a_ship_bought_this_turn_is_hidden_from_the_enemy_until_resolution() {
    let mut driver = crowded();
    let commander = driver.commander_seat(Side::A);
    let events = driver.ok(
        commander,
        Command::BuyShip {
            planet: PlanetId::new("a2"),
        },
    );
    let enemy = driver
        .campaign
        .view(Viewer::Seat(PlayerId::new(1)), driver.now());
    let spectator = driver.campaign.view(Viewer::Spectator, driver.now());
    assert_eq!(enemy.fleets[Side::A].ships.len(), 1);
    assert_eq!(spectator.fleets[Side::A].ships.len(), 1);
    assert!(
        events
            .iter()
            .any(|event| matches!(event, Event::ShipBuilt { .. })
                && !event.visible_to(Some(Side::B)))
    );
    driver.confirm_both();
    let enemy = driver
        .campaign
        .view(Viewer::Seat(PlayerId::new(1)), driver.now());
    assert_eq!(
        enemy.fleets[Side::A].ships.len(),
        2,
        "revealed once the turn resolved"
    );
}

#[test]
fn teammate_votes_are_tallied_for_the_own_side_only() {
    let mut driver = crowded();
    let ship = driver.only_ship(Side::A);
    driver.ok(
        2,
        Command::FleetVote {
            ship,
            to: PlanetId::new("a2"),
        },
    );
    let own = driver
        .campaign
        .view(Viewer::Seat(PlayerId::new(2)), driver.now());
    let enemy = driver
        .campaign
        .view(Viewer::Seat(PlayerId::new(3)), driver.now());
    assert_eq!(own.fleets[Side::A].ships[0].votes.count, 1);
    assert_eq!(
        own.my_vote,
        Some(MyVote::Move {
            ship: ShipId::new(1),
            to: PlanetId::new("a2")
        })
    );
    assert_eq!(enemy.fleets[Side::A].ships[0].votes.count, 0);
}

#[test]
fn spectators_get_no_shop_election_or_payouts() {
    let driver = crowded();
    let view = driver.campaign.view(Viewer::Spectator, driver.now());
    assert!(view.shop.is_none());
    assert!(view.election.is_none());
    assert!(
        view.planets
            .iter()
            .all(|planet| planet.attack_win.get() == 0)
    );
}

#[test]
fn the_clock_counts_down_in_whole_seconds_from_the_server_time() {
    let mut driver = Driver::started(&Options {
        settings: serde_json::json!({ "gameplay": { "turnSeconds": 60 } }),
        ..Options::default()
    });
    driver.advance(10_500);
    let view = driver.campaign.view(Viewer::Spectator, driver.now());
    assert_eq!(view.clock.unwrap().seconds_left, 50);
}

#[test]
fn enemy_world_payouts_are_previewed_for_the_attacker() {
    let driver = crowded();
    let view = driver
        .campaign
        .view(Viewer::Seat(PlayerId::new(0)), driver.now());
    let bcap = view
        .planets
        .iter()
        .find(|planet| planet.id.as_str() == "bcap")
        .unwrap();
    assert!(bcap.attack_win.get() > 0);
    assert!(bcap.attack_loss.get() > 0);
    let n1 = view
        .planets
        .iter()
        .find(|planet| planet.id.as_str() == "n1")
        .unwrap();
    assert_eq!(n1.attack_win.get(), 0, "a neutral world pays no battle win");
    assert_eq!(
        n1.conquer.get(),
        500,
        "a neutral world pays the conquer credit"
    );
    assert_eq!(
        bcap.conquer.get(),
        0,
        "an owned world has no conquer credit"
    );
    let spectator = driver.campaign.view(Viewer::Spectator, driver.now());
    assert!(
        spectator
            .planets
            .iter()
            .all(|planet| planet.conquer.get() == 0)
    );
}

#[test]
fn a_commander_has_no_shop_vote_of_their_own() {
    let mut driver = crowded();
    let commander = driver.commander_seat(Side::A);
    assert!(
        driver
            .player(
                commander,
                Command::ShopVote {
                    item: Driver::slug("gun-tier")
                }
            )
            .is_err()
    );
    driver.ok(
        2,
        Command::ShopVote {
            item: Driver::slug("gun-tier"),
        },
    );
    let view = driver
        .campaign
        .view(Viewer::Seat(PlayerId::new(commander)), driver.now());
    let shop = view.shop.unwrap();
    assert_eq!(shop.my_vote, None);
    let votes = shop.items.iter().find_map(|item| match item {
        gc_domain::ShopItemView::Upgrade { id, votes, .. } if id.as_str() == "gun-tier" => {
            Some(*votes)
        }
        _ => None,
    });
    assert_eq!(votes, Some(1));
}
