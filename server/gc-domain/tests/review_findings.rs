//! Review findings in the rules: each test pins the correct behavior and fails until the bug is fixed.

mod support;

use gc_content::{PerSide, PlanetId, Side};
use gc_domain::{Command, PlayerId, PlayerStat, Reject, Report, Viewer};
use serde_json::json;
use support::{Driver, Options, seat};

/// The view of seat `id`.
fn view(d: &Driver, id: u32) -> gc_domain::CampaignView {
    d.campaign.view(Viewer::Seat(PlayerId::new(id)), d.now())
}

#[test]
fn a_hull_bought_this_turn_does_not_show_in_the_enemys_planet_fleet_marks() {
    let mut d = Driver::started(&Options {
        settings: json!({ "gameplay": { "startingUnits": 10 } }),
        ..Options::default()
    });
    d.ok(
        1,
        Command::BuyShip {
            planet: PlanetId::new("b2"),
        },
    );
    let enemy = view(&d, 0);
    let b2 = enemy
        .planets
        .iter()
        .find(|planet| planet.id.as_str() == "b2")
        .unwrap();
    assert!(
        !b2.fleets_present.contains(&Side::B),
        "planet b2 tells side a that b built a hull there this turn"
    );
}

#[test]
fn a_huge_call_cooldown_never_overflows_the_turn_counter() {
    let seats = (0..8)
        .map(|id| seat(id, if id % 2 == 0 { Side::A } else { Side::B }))
        .collect();
    let settings = json!({ "gameplay": { "elections": { "callCooldownTurns": u32::MAX } } });
    let mut d = Driver::lobby(&Options {
        settings,
        seats,
        ..Options::default()
    });
    d.ok(
        0,
        Command::Start {
            commanders: PerSide::new(None, Some(PlayerId::new(1))),
        },
    );
    d.ok(2, Command::CallElection);
    d.order(Side::A, "bcap").unwrap();
    d.confirm(Side::A).unwrap();
    let declared = d.confirm(Side::B);
    assert!(
        declared.is_ok(),
        "declaring the battle fails the petition and must not overflow"
    );
    assert_eq!(
        d.player(2, Command::CallElection).ok(),
        None,
        "the cooldown still blocks a new petition"
    );
}

#[test]
fn a_huge_immunity_never_overflows_the_turn_counter() {
    let seats = (0..8)
        .map(|id| seat(id, if id % 2 == 0 { Side::A } else { Side::B }))
        .collect();
    let settings = json!({ "gameplay": { "elections": { "immunityTurns": u32::MAX } } });
    let mut d = Driver::lobby(&Options {
        settings,
        seats,
        ..Options::default()
    });
    d.ok(
        0,
        Command::Start {
            commanders: PerSide::new(None, Some(PlayerId::new(1))),
        },
    );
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
    d.ok(
        6,
        Command::CastBallot {
            candidate: PlayerId::new(2),
        },
    );
    d.advance(30_000);
    d.system(Command::Tick).unwrap();
    d.confirm(Side::A).unwrap();
    assert!(
        d.confirm(Side::B).is_ok(),
        "seating the winner must not overflow"
    );
    assert_eq!(d.commander_seat(Side::A), 2);
}

#[test]
fn huge_battle_stats_saturate_instead_of_overflowing_the_campaign_score() {
    let mut d = Driver::started(&Options::default());
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    let row = PlayerStat {
        player: PlayerId::new(0),
        kills: Some(u32::MAX),
        assists: None,
        eliminations: u32::MAX,
        deaths: 0,
        score: Some(u32::MAX),
        placement: Some(u32::MAX),
    };
    let report = Report {
        players: vec![row, row],
        ..Report::default()
    };
    assert!(
        d.player(
            0,
            Command::ReportBattle {
                winner: Side::A,
                report
            }
        )
        .is_ok(),
        "two max rows for one seat must not overflow"
    );
}

#[test]
fn stacked_grant_bonuses_never_overflow_the_upgrade_rung() {
    let d = Driver::started(&Options {
        settings: json!({ "galaxyId": "spec-overflow" }),
        ..Options::default()
    });
    let shop = view(&d, 0).shop.unwrap();
    assert!(
        !shop.items.is_empty(),
        "the shop of a side owning two huge grants renders"
    );
}

/// A host settings patch.
fn patch(value: &serde_json::Value) -> Command {
    Command::EditSettings {
        patch: value.as_object().unwrap().clone(),
    }
}

#[test]
fn the_galaxy_cannot_change_after_the_lobby() {
    let mut d = Driver::started(&Options::default());
    let before = d.campaign.clone();
    assert_eq!(
        d.player(0, patch(&json!({ "galaxyId": "spec-bonus" }))),
        Err(Reject::SetupLocked)
    );
    assert_eq!(d.campaign, before);
}

#[test]
fn the_factions_cannot_change_after_the_lobby() {
    let mut d = Driver::started(&Options::default());
    let swapped = json!({ "factions": { "a": "galactic-empire", "b": "rebel-alliance" } });
    let mut lobby = Driver::lobby(&Options::default());
    assert!(
        lobby.player(0, patch(&swapped)).is_ok(),
        "the lobby accepts the swapped factions"
    );
    assert_eq!(d.player(0, patch(&swapped)), Err(Reject::SetupLocked));
}

/// Unit prices of side `side`'s shop, by item id.
fn unit_prices(campaign: &gc_domain::Campaign, side: Side) -> Vec<(String, u64)> {
    campaign.snapshot().catalogs[side]
        .items
        .iter()
        .filter_map(|item| match item {
            gc_domain::CatalogItem::Unit(unit) => Some((unit.id.to_string(), unit.cost.get())),
            gc_domain::CatalogItem::Upgrade(_) => None,
        })
        .collect()
}

#[test]
fn a_new_price_multiplier_after_the_lobby_reprices_the_shops_and_ships_only() {
    let mut d = Driver::started(&Options::default());
    let before = d.campaign.clone();
    let ship = before.snapshot().factions[Side::A].ship_cost.get();
    d.ok(0, patch(&json!({ "gameplay": { "priceMultiplier": 3 } })));
    for side in Side::BOTH {
        let was = unit_prices(&before, side);
        let now = unit_prices(&d.campaign, side);
        assert_eq!(was.len(), now.len(), "the shop keeps its items");
        assert!(
            was.iter().zip(&now).all(|((_, old), (_, new))| *old == 0 || new > old),
            "side {side}'s prices rose: {was:?} -> {now:?}"
        );
    }
    assert!(d.campaign.snapshot().factions[Side::A].ship_cost.get() > ship, "the ship price rose");
    assert_eq!(d.campaign.board(), before.board(), "the board is untouched");
    for side in Side::BOTH {
        assert_eq!(d.campaign.economy(side), before.economy(side), "side {side}'s treasury and stock are untouched");
    }
}

#[test]
fn a_faction_price_override_is_allowed_after_the_lobby_but_its_treasury_is_not() {
    let mut d = Driver::started(&Options::default());
    let faction = d.campaign.snapshot().factions[Side::A].id.to_string();
    let (item, old) = unit_prices(&d.campaign, Side::A).into_iter().next().expect("side a sells a unit");
    d.ok(0, patch(&json!({ "gameplay": { "factionDefaults": { faction.clone(): { "itemCosts": { item.clone(): 40 }, "shipCost": 9 } } } })));
    let new = unit_prices(&d.campaign, Side::A).into_iter().find(|(id, _)| *id == item).expect("the unit stays").1;
    assert!(new > old, "{item} costs {new}, was {old}");
    let before = d.campaign.clone();
    assert_eq!(
        d.player(0, patch(&json!({ "gameplay": { "factionDefaults": { faction: { "startingUnits": 9 } } } }))),
        Err(Reject::SetupLocked)
    );
    assert_eq!(d.campaign, before);
}

/// Gameplay balance cannot change once the campaign runs.
#[test]
fn balance_is_locked_after_the_lobby() {
    let mut d = Driver::started(&Options::default());
    let before = d.campaign.clone();
    assert!(
        d.player(0, patch(&json!({ "gameplay": { "turnSeconds": 120 } }))).is_err(),
        "gameplay changed after the start"
    );
    assert_eq!(d.campaign, before);
}

#[test]
fn a_negative_battle_duration_is_rejected_like_the_ts_server_did() {
    let mut d = Driver::started(&Options::default());
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    let report = Report {
        duration_seconds: Some(-5.0),
        ..Report::default()
    };
    assert!(
        d.player(
            0,
            Command::ReportBattle {
                winner: Side::A,
                report
            }
        )
        .is_err()
    );
}
