//! Ported spec (server/src/game/spec/resolution + shop + victory): resolution, battles, payouts, respawn, shop, wins.

mod support;

use gc_content::{PerSide, PlanetId, Side};
use gc_domain::{Command, HostStatus, PhaseName, PlayerId, PlayerStat, Reject, Report, Stage};
use serde_json::{Value, json};
use support::{Driver, Options, seat};

/// Zeroes the shipped starting loadout when a test doesn't specify one, so shop specs start from empty stock.
fn with_empty_loadout(mut settings: Value) -> Value {
    let has_loadout = settings
        .get("gameplay")
        .and_then(|g| g.get("loadout"))
        .is_some();
    if !has_loadout {
        let counts: serde_json::Map<String, Value> = gc_content::Balance::shipped()
            .loadout_of(Side::A)
            .counts
            .keys()
            .map(|k| (k.clone(), json!(0)))
            .collect();
        let side = json!({ "counts": counts, "gunTier": 0, "starUnlocks": 0 });
        let gameplay = settings
            .as_object_mut()
            .expect("settings object")
            .entry("gameplay")
            .or_insert_with(|| json!({}));
        gameplay
            .as_object_mut()
            .expect("gameplay object")
            .insert("loadout".to_owned(), json!({ "a": side, "b": side }));
    }
    settings
}

/// A started 1v1 with the given settings.
fn started(settings: Value) -> Driver {
    Driver::started(&Options {
        settings: with_empty_loadout(settings),
        ..Options::default()
    })
}

/// Four seats: 0 and 2 on a (0 commands), 1 and 3 on b (1 commands).
fn crowded(settings: Value) -> Driver {
    let mut d = Driver::lobby(&Options {
        settings: with_empty_loadout(settings),
        seats: vec![
            seat(0, Side::A),
            seat(1, Side::B),
            seat(2, Side::A),
            seat(3, Side::B),
        ],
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

/// A planet id.
fn planet(id: &str) -> PlanetId {
    PlanetId::new(id)
}

/// The live fight's planet, attacker, and stage.
fn fight(d: &Driver) -> Option<(String, Side, Stage)> {
    match &d.campaign.turn().phase {
        gc_domain::Phase::Battle { fight, .. } => Some((
            fight.planet.as_str().to_owned(),
            fight.attacker,
            fight.stage,
        )),
        _ => None,
    }
}

/// Side a walks acap -> a2 -> n1 -> b2 (ground battle at b2 waits).
fn ground_invasion_of_b2(d: &mut Driver) {
    d.order(Side::A, "a2").unwrap();
    d.confirm_both();
    d.order(Side::A, "n1").unwrap();
    d.confirm_both();
    d.order(Side::A, "b2").unwrap();
    d.confirm_both();
}

/// Side a's ship flies into b's capital (orbit battle waits).
fn orbit_at_bcap(d: &mut Driver) {
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
}

/// Buys an item as the side's commander.
fn buy(d: &mut Driver, side: Side, item: &str) -> Result<Vec<gc_domain::Event>, Reject> {
    let commander = d.commander_seat(side);
    d.player(
        commander,
        Command::BuyItem {
            item: Driver::slug(item),
        },
    )
}

/// Listed unit price.
fn listed(d: &Driver, side: Side, item: &str) -> u64 {
    match d.campaign.snapshot().catalogs[side].find(item).unwrap() {
        gc_domain::CatalogItem::Unit(unit) => unit.cost.get(),
        gc_domain::CatalogItem::Upgrade(_) => panic!("{item} is an upgrade"),
    }
}

/// Team stock of an item.
fn pool(d: &Driver, side: Side, item: &str) -> u32 {
    d.campaign
        .economy(side)
        .pool()
        .get(item)
        .copied()
        .unwrap_or(0)
}

#[test]
fn side_a_moves_first_on_odd_turns_and_b_on_even_turns() {
    let mut d = started(json!({}));
    d.order(Side::A, "a2").unwrap();
    d.order(Side::B, "acap").unwrap();
    d.confirm_both();
    assert_eq!(fight(&d).map(|f| f.1), Some(Side::B));
    assert_eq!(d.ship_planets(Side::A), vec![Some("a2".to_owned())]);
    let mut e = started(json!({}));
    e.confirm_both();
    e.order(Side::B, "acap").unwrap();
    e.order(Side::A, "bcap").unwrap();
    e.confirm_both();
    assert_eq!(fight(&e), Some(("acap".to_owned(), Side::B, Stage::Orbit)));
}

#[test]
fn moving_onto_a_neutral_captures_it_with_no_battle_and_only_the_conquer_credit_and_waypoints_never_flip()
 {
    let mut d = started(json!({}));
    d.order(Side::A, "a2").unwrap();
    d.confirm_both();
    let before = (d.credits(Side::A), d.credits(Side::B));
    d.order(Side::A, "n1").unwrap();
    d.confirm_both();
    assert_eq!(d.owner("n1"), Some(Side::A));
    assert_eq!(
        (d.credits(Side::A), d.credits(Side::B)),
        (before.0 + 500, before.1)
    );
    assert_eq!(d.campaign.stats().history().len(), 0);
    let mut w = started(json!({}));
    w.order(Side::A, "a2").unwrap();
    w.confirm_both();
    w.order(Side::A, "w1").unwrap();
    w.confirm_both();
    assert_eq!(w.owner("w1"), None);
}

#[test]
fn an_empty_enemy_world_starts_one_ground_battle_and_an_enemy_ship_starts_an_orbit_battle() {
    let mut d = started(json!({}));
    ground_invasion_of_b2(&mut d);
    assert_eq!(fight(&d), Some(("b2".to_owned(), Side::A, Stage::Ground)));
    let mut o = started(json!({}));
    orbit_at_bcap(&mut o);
    assert_eq!(fight(&o), Some(("bcap".to_owned(), Side::A, Stage::Orbit)));
    assert!(
        o.campaign
            .view(gc_domain::Viewer::Seat(PlayerId::new(0)), o.now())
            .clock
            .is_none()
    );
}

/// Only the death of the ordered ship cancels a waiting side's move.
#[test]
fn losing_an_unordered_ship_to_the_first_mover_keeps_the_waiting_sides_move() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 10 } }));
    d.ok(
        1,
        Command::BuyShip {
            planet: planet("b2"),
        },
    );
    let mover = d
        .campaign
        .board()
        .fleet(Side::B)
        .ships()
        .iter()
        .find(|ship| ship.planet == Some(planet("b2")))
        .unwrap()
        .id;
    d.order(Side::A, "bcap").unwrap();
    d.ok(
        1,
        Command::SetOrder {
            ship: mover,
            to: planet("n1"),
        },
    );
    d.confirm_both();
    d.report(Side::A).unwrap();
    assert_eq!(
        d.campaign
            .board()
            .fleet(Side::B)
            .ship(mover)
            .and_then(|ship| ship.planet.clone()),
        Some(planet("n1")),
        "losing a ship that was not ordered cancelled the waiting side's move"
    );
    assert_eq!(d.owner("n1"), Some(Side::B));
    assert_eq!(d.campaign.turn().number, 2);
}

/// The death of the ordered ship cancels the waiting side's move.
#[test]
fn losing_the_ordered_ship_to_the_first_mover_cancels_the_waiting_sides_move() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 10 } }));
    d.ok(1, Command::BuyShip { planet: planet("b2") });
    let ships = d.campaign.board().fleet(Side::B).ships();
    let (holder, mover) = (ships[1].id, ships[0].id);
    d.order(Side::A, "bcap").unwrap();
    d.ok(1, Command::SetOrder { ship: mover, to: planet("acap") });
    d.confirm_both();
    d.report(Side::A).unwrap();
    assert!(d.campaign.board().fleet(Side::B).ship(mover).is_none(), "arrange: the ordered ship died");
    let held = d.campaign.board().fleet(Side::B).ship(holder).and_then(|ship| ship.planet.clone());
    assert_eq!(held, Some(planet("b2")), "the waiting side moved another ship");
    assert_eq!(d.owner("acap"), Some(Side::A));
}

#[test]
fn the_server_and_the_host_may_report_but_no_other_player() {
    let mut d = started(json!({}));
    orbit_at_bcap(&mut d);
    assert_eq!(
        d.player(
            1,
            Command::ReportBattle {
                winner: Side::B,
                report: Report::default()
            }
        ),
        Err(Reject::NotAllowed)
    );
    assert!(
        d.system(Command::ReportBattle {
            winner: Side::A,
            report: Report::default()
        })
        .is_ok()
    );
}

#[test]
fn a_result_outside_battle_or_twice_for_one_battle_is_rejected() {
    let mut d = started(json!({}));
    assert_eq!(d.report(Side::A), Err(Reject::WrongPhase));
    orbit_at_bcap(&mut d);
    d.report(Side::B).unwrap();
    assert_eq!(d.report(Side::B), Err(Reject::WrongPhase));
    assert_eq!(d.campaign.stats().history().len(), 1);
}

#[test]
fn player_stats_accumulate_into_the_campaign_score() {
    let mut d = started(json!({}));
    orbit_at_bcap(&mut d);
    let row = PlayerStat {
        player: PlayerId::new(0),
        kills: Some(4),
        assists: Some(1),
        eliminations: 5,
        deaths: 2,
        score: Some(300),
        placement: None,
    };
    d.ok(
        0,
        Command::ReportBattle {
            winner: Side::A,
            report: Report {
                players: vec![row],
                ..Report::default()
            },
        },
    );
    let score = d.campaign.stats().score(PlayerId::new(0));
    assert_eq!(
        (
            score.kills,
            score.assists,
            score.eliminations,
            score.deaths,
            score.score
        ),
        (4, 1, 5, 2, 300)
    );
    assert_eq!((score.battles_played, score.battles_won), (1, 1));
}

#[test]
fn stat_rows_for_seats_not_in_the_campaign_are_dropped() {
    let mut d = started(json!({}));
    orbit_at_bcap(&mut d);
    let ghost = PlayerStat {
        player: PlayerId::new(99),
        kills: None,
        assists: None,
        eliminations: 5,
        deaths: 0,
        score: None,
        placement: None,
    };
    d.ok(
        0,
        Command::ReportBattle {
            winner: Side::A,
            report: Report {
                players: vec![ghost],
                ..Report::default()
            },
        },
    );
    assert_eq!(
        d.campaign.stats().score(PlayerId::new(99)).battles_played,
        0
    );
}

#[test]
fn the_last_result_opens_the_next_planning_turn() {
    let mut d = started(json!({}));
    orbit_at_bcap(&mut d);
    d.report(Side::B).unwrap();
    assert_eq!(
        (d.phase(), d.campaign.turn().number),
        (PhaseName::Planning, 2)
    );
}

#[test]
fn an_orbit_loss_destroys_the_attacker_and_an_orbit_win_destroys_the_defender() {
    let mut d = started(json!({}));
    orbit_at_bcap(&mut d);
    d.report(Side::B).unwrap();
    assert_eq!(d.owner("bcap"), Some(Side::B));
    assert_eq!(d.ship_planets(Side::B), vec![Some("bcap".to_owned())]);
    let mut w = started(json!({}));
    orbit_at_bcap(&mut w);
    w.report(Side::A).unwrap();
    assert!(w.ship_planets(Side::A).contains(&Some("bcap".to_owned())));
    assert!(!w.ship_planets(Side::B).contains(&Some("bcap".to_owned())));
}

#[test]
fn a_ground_win_flips_the_planet_and_a_ground_loss_destroys_the_attacker() {
    let mut d = started(json!({}));
    ground_invasion_of_b2(&mut d);
    d.report(Side::A).unwrap();
    assert_eq!(d.owner("b2"), Some(Side::A));
    assert!(d.ship_planets(Side::A).contains(&Some("b2".to_owned())));
    let mut l = started(json!({}));
    ground_invasion_of_b2(&mut l);
    l.report(Side::B).unwrap();
    assert_eq!(l.owner("b2"), Some(Side::B));
    assert!(!l.ship_planets(Side::A).contains(&Some("b2".to_owned())));
}

#[test]
fn a_taken_planet_pays_the_attacker_the_capture_and_the_defender_the_loss() {
    let mut d = started(json!({ "gameplay": { "rounding": { "step": 1, "mode": "nearest" }, "defendReward": 1 } }));
    ground_invasion_of_b2(&mut d);
    let before = (d.credits(Side::A), d.credits(Side::B));
    d.report(Side::A).unwrap();
    assert_eq!(d.credits(Side::A) - before.0, 300);
    assert_eq!(d.credits(Side::B) - before.1, 200, "losing a world pays the loss reward, not the defence share");
}

#[test]
fn a_held_planet_pays_the_defender_the_shipped_share_by_default_and_the_attacker_the_loss() {
    let mut d = started(json!({ "gameplay": { "rounding": { "step": 1, "mode": "nearest" } } }));
    ground_invasion_of_b2(&mut d);
    let before = (d.credits(Side::A), d.credits(Side::B));
    d.report(Side::B).unwrap();
    assert_eq!(d.credits(Side::A) - before.0, 200, "the shipped loss share is 0.4");
    assert_eq!(d.credits(Side::B) - before.1, 210, "the shipped defence share is 0.7");
}

#[test]
fn a_held_planet_pays_the_defender_its_share_of_the_capture() {
    let mut d = started(json!({ "gameplay": { "rounding": { "step": 1, "mode": "nearest" }, "defendReward": 0.5 } }));
    ground_invasion_of_b2(&mut d);
    let before = (d.credits(Side::A), d.credits(Side::B));
    d.report(Side::B).unwrap();
    assert_eq!(d.credits(Side::A) - before.0, 200);
    assert_eq!(d.credits(Side::B) - before.1, 150, "half of the capture reward times the planet's win multiplier");
}

#[test]
fn a_full_defence_share_pays_the_defenders_battle_income_like_a_capture() {
    let mut d = started(json!({
        "galaxyId": "spec-bonus",
        "gameplay": { "lossReward": 0, "defendReward": 1, "rounding": { "step": 1, "mode": "nearest" } }
    }));
    ground_invasion_of_b2(&mut d);
    let before = d.credits(Side::B);
    d.report(Side::B).unwrap();
    assert_eq!(d.credits(Side::B) - before, 375, "b2's 25% battle income counts for its holder");
}

#[test]
fn the_defenders_planet_view_shows_what_a_hold_pays_and_the_attackers_shows_nothing() {
    let d = started(json!({ "gameplay": { "rounding": { "step": 1, "mode": "nearest" }, "defendReward": 0.5 } }));
    let b2_for = |side: Side| {
        let viewer = gc_domain::Viewer::Seat(PlayerId::new(d.commander_seat(side)));
        d.campaign.view(viewer, d.now()).planets.into_iter().find(|row| row.id.as_str() == "b2").unwrap()
    };
    let held = b2_for(Side::B);
    assert_eq!(held.defend.get(), 150);
    let attacked = b2_for(Side::A);
    assert_eq!(attacked.attack_win.get(), 300);
    assert_eq!(attacked.defend.get(), 0, "side a does not own b2");
}

#[test]
fn a_held_space_defense_pays_the_defender_its_share_and_the_attacker_the_loss() {
    let mut d = started(json!({ "gameplay": { "defendReward": 0.5 } }));
    orbit_at_bcap(&mut d);
    let before = (d.credits(Side::A), d.credits(Side::B));
    d.report(Side::B).unwrap();
    assert_eq!(d.credits(Side::A) - before.0, 300, "the failed space attack pays the loss reward");
    assert_eq!(d.credits(Side::B) - before.1, 200, "half of the capture reward times bcap's win multiplier");
}

#[test]
fn a_lost_space_defense_pays_the_defender_the_loss() {
    let mut d = started(json!({ "gameplay": { "defendReward": 0.5 } }));
    orbit_at_bcap(&mut d);
    let before = d.credits(Side::B);
    d.report(Side::A).unwrap();
    assert_eq!(d.credits(Side::B) - before, 300, "losing a world in orbit pays the loss reward");
}

#[test]
fn a_waypoint_orbit_battle_pays_standard_win_and_loss_rewards() {
    let setup = || {
        let mut d = started(json!({ "gameplay": { "rounding": { "step": 1, "mode": "nearest" } } }));
        d.order(Side::A, "a2").unwrap();
        d.order(Side::B, "b2").unwrap();
        d.confirm_both();
        d.order(Side::A, "w1").unwrap();
        d.order(Side::B, "w1").unwrap();
        d.confirm_both();
        assert_eq!(fight(&d), Some(("w1".to_owned(), Side::A, Stage::Orbit)));
        d
    };
    let mut attacker_wins = setup();
    let before = (attacker_wins.credits(Side::A), attacker_wins.credits(Side::B));
    attacker_wins.report(Side::A).unwrap();
    assert_eq!(attacker_wins.credits(Side::A) - before.0, 1000, "waypoint winner earns the standard win reward");
    assert_eq!(attacker_wins.credits(Side::B) - before.1, 400, "waypoint loser earns the standard loss reward");

    let mut defender_wins = setup();
    let before = (defender_wins.credits(Side::A), defender_wins.credits(Side::B));
    defender_wins.report(Side::B).unwrap();
    assert_eq!(defender_wins.credits(Side::B) - before.1, 1000, "waypoint winner earns the standard win reward");
    assert_eq!(defender_wins.credits(Side::A) - before.0, 400, "waypoint loser earns the standard loss reward");
}

#[test]
fn a_payout_is_rounded_once_with_the_magnitude_step_rounding_up() {
    let mut d = started(json!({ "gameplay": { "winReward": 1.2345, "lossReward": 0 } }));
    ground_invasion_of_b2(&mut d);
    let before = (d.credits(Side::A), d.credits(Side::B));
    d.report(Side::A).unwrap();
    assert_eq!(d.credits(Side::A) - before.0, 380);
    assert_eq!(d.credits(Side::B), before.1);
}

#[test]
fn losing_the_last_ship_respawns_one_with_a_fresh_id_at_the_capital() {
    let mut d = started(json!({ "gameplay": { "respawnTurns": 0 } }));
    let lost = d.only_ship(Side::A);
    orbit_at_bcap(&mut d);
    d.report(Side::B).unwrap();
    assert_eq!(d.ship_planets(Side::A), vec![Some("acap".to_owned())]);
    assert_ne!(d.only_ship(Side::A), lost);
}

#[test]
fn a_side_keeps_its_other_ships_and_gets_no_respawn_while_any_survives() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 10 } }));
    d.ok(
        1,
        Command::BuyShip {
            planet: planet("b2"),
        },
    );
    orbit_at_bcap(&mut d);
    d.report(Side::A).unwrap();
    assert_eq!(d.campaign.board().fleet(Side::B).ships().len(), 1);
}

#[test]
fn battle_server_status_is_system_only_except_a_host_retry_and_battle_only() {
    let mut d = started(json!({}));
    assert_eq!(
        d.system(Command::SetBattleHost(HostStatus::Ready {
            server_id: "s".into()
        })),
        Err(Reject::WrongPhase)
    );
    orbit_at_bcap(&mut d);
    assert!(
        d.system(Command::SetBattleHost(HostStatus::Ready {
            server_id: "s".into()
        }))
        .is_ok()
    );
    assert_eq!(
        d.player(
            0,
            Command::SetBattleHost(HostStatus::Failed {
                message: "boom".into()
            })
        ),
        Err(Reject::NotAllowed)
    );
    assert!(
        d.player(0, Command::SetBattleHost(HostStatus::Starting))
            .is_ok(),
        "the host may retry"
    );
    assert_eq!(
        d.player(1, Command::SetBattleHost(HostStatus::Starting)),
        Err(Reject::NotAllowed)
    );
}

#[test]
fn surrender_is_refused_in_multiplayer_and_hands_the_battle_to_the_ai_in_singleplayer() {
    let mut d = started(json!({}));
    orbit_at_bcap(&mut d);
    assert_eq!(
        d.player(0, Command::Surrender),
        Err(Reject::NotSingleplayer)
    );
    let mut s = Driver::started(&Options {
        play: gc_domain::Play::Singleplayer,
        seats: vec![seat(0, Side::A)],
        ..Options::default()
    });
    s.order(Side::A, "bcap").unwrap();
    s.confirm(Side::A).unwrap();
    s.send(gc_domain::Actor::Ai(Side::B), Command::ConfirmTurn)
        .unwrap();
    assert_eq!(s.phase(), PhaseName::Battle);
    s.ok(0, Command::Surrender);
    assert_eq!(
        s.campaign
            .stats()
            .history()
            .last()
            .map(|record| record.winner),
        Some(Side::B)
    );
}

#[test]
fn battle_cheats_leave_the_battle_running_until_someone_presses_win() {
    let mut d = started(json!({ "battleCheats": true }));
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    assert_eq!(d.phase(), PhaseName::Battle, "cheats no longer resolve a battle on their own");
    d.ok(1, Command::WinBattle);
    assert_eq!(d.campaign.stats().history().last().map(|record| record.winner), Some(Side::B), "the presser's side wins");
}

#[test]
fn battle_cheats_let_a_pvp_player_surrender() {
    let mut d = started(json!({ "battleCheats": true }));
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    d.ok(0, Command::Surrender);
    assert_eq!(d.campaign.stats().history().last().map(|record| record.winner), Some(Side::B));
}

#[test]
fn winning_a_battle_outright_is_refused_without_battle_cheats() {
    let mut d = started(json!({}));
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    assert_eq!(d.player(0, Command::WinBattle), Err(Reject::CheatsOff));
    assert_eq!(d.phase(), PhaseName::Battle);
}

#[test]
fn the_commander_buys_a_count_unit_the_treasury_drops_by_its_price_and_the_pool_gains_a_pack() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 2 } }));
    let (price, before) = (
        listed(&d, Side::A, "rebel-rocket-trooper"),
        d.credits(Side::A),
    );
    buy(&mut d, Side::A, "rebel-rocket-trooper").unwrap();
    buy(&mut d, Side::A, "rebel-rocket-trooper").unwrap();
    assert_eq!(d.credits(Side::A), before - 2 * price);
    assert_eq!(pool(&d, Side::A, "rebel-rocket-trooper"), 16);
}

#[test]
fn listed_unit_prices_are_unit_cost_times_scale() {
    let d = started(json!({ "gameplay": { "itemCosts": { "rebel-rocket-trooper": 0.37 } } }));
    assert_eq!(listed(&d, Side::A, "rebel-rocket-trooper"), 370);
}

#[test]
fn only_the_sides_commander_buys_and_only_from_its_own_catalog() {
    let mut d = crowded(json!({}));
    assert_eq!(
        d.player(
            2,
            Command::BuyItem {
                item: Driver::slug("rebel-rocket-trooper")
            }
        ),
        Err(Reject::NotCommander)
    );
    assert_eq!(
        d.player(
            1,
            Command::BuyItem {
                item: Driver::slug("rebel-rocket-trooper")
            }
        ),
        Err(Reject::UnknownItem)
    );
}

#[test]
fn an_unaffordable_purchase_changes_nothing_and_an_exact_one_leaves_zero() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 0.05 } }));
    let before = d.campaign.economy(Side::A).clone();
    assert_eq!(
        buy(&mut d, Side::A, "rebel-rocket-trooper"),
        Err(Reject::NotEnoughCredits)
    );
    assert_eq!(d.campaign.economy(Side::A), &before);
    let mut e = started(json!({ "gameplay": { "startingUnits": 0.65 } }));
    buy(&mut e, Side::A, "rebel-rocket-trooper").unwrap();
    assert_eq!(e.credits(Side::A), 0);
}

#[test]
fn shop_votes_are_one_per_teammate_never_the_commanders_and_reset_each_turn() {
    let mut d = crowded(json!({}));
    d.ok(
        2,
        Command::ShopVote {
            item: Driver::slug("rebel-rocket-trooper"),
        },
    );
    d.ok(
        2,
        Command::ShopVote {
            item: Driver::slug("leia"),
        },
    );
    assert_eq!(d.campaign.economy(Side::A).votes().len(), 1);
    assert_eq!(
        d.player(
            0,
            Command::ShopVote {
                item: Driver::slug("rebel-rocket-trooper")
            }
        ),
        Err(Reject::CommanderCannot)
    );
    assert_eq!(
        d.player(
            2,
            Command::ShopVote {
                item: Driver::slug("vader")
            }
        ),
        Err(Reject::UnknownItem)
    );
    d.confirm_both();
    assert!(d.campaign.economy(Side::A).votes().is_empty());
}

#[test]
fn a_teammate_can_take_back_their_shop_vote_and_only_theirs() {
    let mut d = crowded(json!({}));
    d.ok(
        2,
        Command::ShopVote {
            item: Driver::slug("rebel-rocket-trooper"),
        },
    );
    d.ok(
        3,
        Command::ShopVote {
            item: Driver::slug("vader"),
        },
    );
    d.ok(2, Command::ClearShopVote);
    assert!(d.campaign.economy(Side::A).votes().is_empty());
    assert_eq!(
        d.campaign
            .economy(Side::B)
            .votes()
            .keys()
            .map(|id| id.get())
            .collect::<Vec<_>>(),
        vec![3]
    );
    assert_eq!(
        d.player(0, Command::ClearShopVote),
        Err(Reject::CommanderCannot)
    );
}

#[test]
fn taking_back_a_shop_vote_that_is_gone_changes_nothing() {
    let mut d =
        crowded(json!({ "gameplay": { "modes": { "hero": "unlock" }, "startingUnits": 6 } }));
    d.ok(2, Command::ClearShopVote);
    d.ok(
        2,
        Command::ShopVote {
            item: Driver::slug("leia"),
        },
    );
    buy(&mut d, Side::A, "leia").unwrap();
    d.ok(2, Command::ClearShopVote);
    assert!(d.campaign.economy(Side::A).votes().is_empty());
}

#[test]
fn there_is_no_auto_buy_when_the_timer_expires() {
    let mut d = crowded(json!({}));
    d.ok(
        2,
        Command::ShopVote {
            item: Driver::slug("rebel-rocket-trooper"),
        },
    );
    let before = d.credits(Side::A);
    d.advance(600_000);
    d.system(Command::Tick).unwrap();
    assert_eq!(
        (
            d.credits(Side::A),
            pool(&d, Side::A, "rebel-rocket-trooper")
        ),
        (before, 0)
    );
}

#[test]
fn an_unlock_mode_purchase_unlocks_once_and_clears_votes_on_it() {
    let mut d =
        crowded(json!({ "gameplay": { "modes": { "hero": "unlock" }, "startingUnits": 6 } }));
    d.ok(
        2,
        Command::ShopVote {
            item: Driver::slug("leia"),
        },
    );
    buy(&mut d, Side::A, "leia").unwrap();
    assert!(
        d.campaign
            .economy(Side::A)
            .unlocks()
            .iter()
            .any(|id| id.as_str() == "leia")
    );
    assert!(d.campaign.economy(Side::A).votes().is_empty());
    assert_eq!(buy(&mut d, Side::A, "leia"), Err(Reject::ItemFinished));
}

#[test]
fn an_unlock_mode_purchase_charges_the_unlock_cost() {
    let mut d = crowded(
        json!({ "gameplay": { "modes": { "hero": "unlock" }, "unlockCosts": { "leia": 2.5 }, "startingUnits": 5 } }),
    );
    assert_eq!(listed(&d, Side::A, "leia"), 2500);
    let before = d.credits(Side::A);
    buy(&mut d, Side::A, "leia").unwrap();
    assert_eq!(before - d.credits(Side::A), 2500);
}

#[test]
fn upgrade_rungs_advance_one_at_a_time_at_each_rungs_price_and_stop_at_the_top() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 50 } }));
    let before = d.credits(Side::A);
    buy(&mut d, Side::A, "gun-tier").unwrap();
    buy(&mut d, Side::A, "gun-tier").unwrap();
    assert_eq!(before - d.credits(Side::A), 800 + 1300);
    buy(&mut d, Side::A, "gun-tier").unwrap();
    buy(&mut d, Side::A, "gun-tier").unwrap();
    assert_eq!(buy(&mut d, Side::A, "gun-tier"), Err(Reject::ItemFinished));
}

#[test]
fn bots_filling_the_lobby_never_count_toward_pack_size() {
    let settings = json!({ "maxPlayers": 40, "botFillCapacity": true, "allowAiReinforcements": true, "gameplay": { "startingUnits": 5 } });
    let mut multi = started(settings.clone());
    buy(&mut multi, Side::A, "rebel-rocket-trooper").unwrap();
    assert_eq!(
        pool(&multi, Side::A, "rebel-rocket-trooper"),
        8,
        "a 1v1 multiplayer pack is sized for one player"
    );
    let mut single = Driver::started(&Options {
        play: gc_domain::Play::Singleplayer,
        seats: vec![seat(0, Side::A)],
        settings: with_empty_loadout(settings),
        ..Options::default()
    });
    buy(&mut single, Side::A, "rebel-rocket-trooper").unwrap();
    assert_eq!(
        pool(&single, Side::A, "rebel-rocket-trooper"),
        8,
        "a singleplayer pack is sized for one player"
    );
}

#[test]
fn with_six_players_per_side_a_reinforcement_pack_holds_ten_and_a_hero_stays_one() {
    let seats = (0..12)
        .map(|id| seat(id, if id % 2 == 0 { Side::A } else { Side::B }))
        .collect();
    let mut d = Driver::lobby(&Options {
        seats,
        settings: with_empty_loadout(json!({ "gameplay": { "startingUnits": 5 } })),
        ..Options::default()
    });
    d.ok(
        0,
        Command::Start {
            commanders: PerSide::new(None, Some(PlayerId::new(1))),
        },
    );
    buy(&mut d, Side::A, "rebel-rocket-trooper").unwrap();
    buy(&mut d, Side::A, "leia").unwrap();
    assert_eq!(
        (
            pool(&d, Side::A, "rebel-rocket-trooper"),
            pool(&d, Side::A, "leia")
        ),
        (10, 1)
    );
}

#[test]
fn planet_discounts_cut_the_exact_price_stack_and_cap_at_100_with_a_floor_of_one() {
    let mut d = started(json!({ "galaxyId": "spec-bonus", "gameplay": { "startingUnits": 20 } }));
    let before = d.credits(Side::A);
    buy(&mut d, Side::A, "rebel-rocket-trooper").unwrap();
    assert_eq!(
        before - d.credits(Side::A),
        330,
        "half of 650 is 325, rounded up to the next 10"
    );
    let before_b = d.credits(Side::B);
    buy(&mut d, Side::B, "empire-rocket-trooper").unwrap();
    assert_eq!(before_b - d.credits(Side::B), 1);
    let before_isb = d.credits(Side::B);
    buy(&mut d, Side::B, "empire-isb-agent").unwrap();
    assert_eq!(
        before_isb - d.credits(Side::B),
        listed(&d, Side::B, "empire-isb-agent")
    );
}

#[test]
fn unlock_worlds_gate_items_and_grant_worlds_add_free_rungs() {
    let mut d = started(json!({ "galaxyId": "spec-bonus", "gameplay": { "startingUnits": 20 } }));
    assert_eq!(buy(&mut d, Side::A, "luke"), Err(Reject::ItemLocked));
    d.order(Side::A, "a2").unwrap();
    d.confirm_both();
    d.order(Side::A, "n1").unwrap();
    d.confirm_both();
    assert!(buy(&mut d, Side::A, "luke").is_ok());
}

#[test]
fn a_grant_world_owned_from_the_start_grants_nothing_until_it_is_conquered() {
    let mut d = started(json!({ "galaxyId": "spec-bonus", "gameplay": { "startingUnits": 20 } }));
    // B starts on b2 (grants gun-tier): the first rung is not free, so it costs the listed first-rung price.
    let before = d.credits(Side::B);
    buy(&mut d, Side::B, "gun-tier").unwrap();
    assert_eq!(before - d.credits(Side::B), 800);
    // A takes the neutral n1 (grants vanguard x2): the grant starts only now.
    assert_eq!(owned_in_shop(&d, Side::A, "rebel-wookiee-warrior"), Some(0));
    d.order(Side::A, "a2").unwrap();
    d.confirm_both();
    d.order(Side::A, "n1").unwrap();
    d.confirm_both();
    assert_eq!(owned_in_shop(&d, Side::A, "rebel-wookiee-warrior"), Some(2));
}

/// A started 1v1 on `galaxy` in which A has taken the neutral grant world n1.
fn holding_the_grant_world(galaxy: &str, gameplay: Value) -> Driver {
    let mut d = started(json!({ "galaxyId": galaxy, "gameplay": gameplay }));
    d.order(Side::A, "a2").unwrap();
    d.confirm_both();
    d.order(Side::A, "n1").unwrap();
    d.confirm_both();
    d
}

/// The bot quota the side's shop shows for a unit.
fn bot_owned_in_shop(d: &Driver, side: Side, item: &str) -> Option<u32> {
    let viewer = gc_domain::Viewer::Seat(PlayerId::new(d.commander_seat(side)));
    let shop = d.campaign.view(viewer, d.now()).shop?;
    shop.items.into_iter().find_map(|row| match row {
        gc_domain::ShopItemView::Unit { id, bot_owned, .. } if id.as_str() == item => bot_owned,
        _ => None,
    })
}

/// The amount and unit of the grant row the side sees on `planet`.
fn grant_row(d: &Driver, side: Side, planet: &str) -> Option<(u32, bool)> {
    let viewer = gc_domain::Viewer::Seat(PlayerId::new(d.commander_seat(side)));
    let view = d.campaign.view(viewer, d.now());
    let row = view.planets.iter().find(|row| row.id.as_str() == planet)?;
    row.bonuses.iter().find_map(|bonus| match bonus {
        gc_domain::BonusView::Grant { qty, in_packs, .. } => Some((*qty, *in_packs)),
        _ => None,
    })
}

#[test]
fn a_pack_grant_adds_that_many_packs_to_the_stock_and_the_bot_quota() {
    let gameplay = json!({ "startingUnits": 20, "packScaling": { "reinforcements": { "base": 6, "perPlayer": 0 }, "bots": { "reinforcements": 7 } } });
    let d = holding_the_grant_world("spec-packs", gameplay);
    // A pack is one purchase: the lobby pack (or the bot pack) plus the 3 of the recruitment center on a2.
    assert_eq!(owned_in_shop(&d, Side::A, "rebel-wookiee-warrior"), Some(2 * (6 + 3)));
    assert_eq!(bot_owned_in_shop(&d, Side::A, "rebel-wookiee-warrior"), Some(2 * (7 + 3)));
    assert_eq!(grant_row(&d, Side::A, "n1"), Some((2, true)), "the card counts packs");
}

#[test]
fn a_pack_grant_grows_with_the_pack_size() {
    let small = json!({ "startingUnits": 20, "packScaling": { "reinforcements": { "base": 2, "perPlayer": 0 } } });
    let large = json!({ "startingUnits": 20, "packScaling": { "reinforcements": { "base": 20, "perPlayer": 0 } } });
    assert_eq!(owned_in_shop(&holding_the_grant_world("spec-packs", small), Side::A, "rebel-wookiee-warrior"), Some(2 * (2 + 3)));
    assert_eq!(owned_in_shop(&holding_the_grant_world("spec-packs", large), Side::A, "rebel-wookiee-warrior"), Some(2 * (20 + 3)));
}

#[test]
fn a_grant_written_before_packs_adds_its_exact_count_whatever_the_pack_size() {
    let gameplay = json!({ "startingUnits": 20, "packScaling": { "reinforcements": { "base": 20, "perPlayer": 0 }, "bots": { "reinforcements": 15 } } });
    let d = holding_the_grant_world("spec-bonus", gameplay);
    assert_eq!(owned_in_shop(&d, Side::A, "rebel-wookiee-warrior"), Some(2));
    assert_eq!(bot_owned_in_shop(&d, Side::A, "rebel-wookiee-warrior"), Some(2));
    assert_eq!(grant_row(&d, Side::A, "n1"), Some((2, false)));
}

#[test]
fn a_pack_of_an_upgrade_is_one_rung() {
    let d = holding_the_grant_world("spec-packs", json!({ "startingUnits": 20 }));
    assert_eq!(d.campaign.market(Side::A).granted("gun-tier"), 2, "two packs of an upgrade are two rungs");
    // b2 is B's from the start, so A sees the row it could still take, as a plain count.
    assert_eq!(grant_row(&d, Side::A, "b2"), Some((1, false)));
}

#[test]
fn a_free_unlock_world_unlocks_the_unit_for_good_while_held_in_unlock_mode() {
    let mut d = started(
        json!({ "galaxyId": "spec-bonus", "gameplay": { "modes": { "hero": "unlock" }, "startingUnits": 20 } }),
    );
    // A holds a2 from the start (free Leia): holding is enough, no conquest needed.
    assert!(unlocked(&d, Side::A, "leia"));
    assert_eq!(buy(&mut d, Side::A, "leia"), Err(Reject::ItemFinished));
    // n1 (free Han) is unlocked the moment A takes it.
    assert!(!unlocked(&d, Side::A, "han"));
    d.order(Side::A, "a2").unwrap();
    d.confirm_both();
    d.order(Side::A, "n1").unwrap();
    d.confirm_both();
    assert!(unlocked(&d, Side::A, "han"));
}

#[test]
fn a_free_unlock_world_only_gates_buying_in_count_mode() {
    let mut d = started(json!({ "galaxyId": "spec-bonus", "gameplay": { "startingUnits": 20 } }));
    assert!(!unlocked(&d, Side::A, "leia"));
    assert!(buy(&mut d, Side::A, "leia").is_ok());
    assert_eq!(buy(&mut d, Side::A, "han"), Err(Reject::ItemLocked));
}

#[test]
fn grants_of_an_unlock_mode_category_do_nothing_and_are_hidden() {
    let mut d = started(
        json!({ "galaxyId": "spec-bonus", "gameplay": { "modes": { "reinforcement": "unlock" }, "startingUnits": 20 } }),
    );
    d.order(Side::A, "a2").unwrap();
    d.confirm_both();
    d.order(Side::A, "n1").unwrap();
    d.confirm_both();
    assert!(!unlocked(&d, Side::A, "rebel-wookiee-warrior"));
    assert!(
        buy(&mut d, Side::A, "rebel-wookiee-warrior").is_ok(),
        "the grant did not unlock it, so it can still be bought"
    );
    let viewer = gc_domain::Viewer::Seat(PlayerId::new(d.commander_seat(Side::A)));
    let view = d.campaign.view(viewer, d.now());
    let n1 = view
        .planets
        .iter()
        .find(|planet| planet.id.as_str() == "n1")
        .unwrap();
    assert!(
        !n1.bonuses
            .iter()
            .any(|bonus| matches!(bonus, gc_domain::BonusView::Grant { .. }))
    );
    assert!(
        n1.bonuses
            .iter()
            .any(|bonus| matches!(bonus, gc_domain::BonusView::Unlock { free: false, .. })),
        "hero mode is count, so Han's row is not free"
    );
}

#[test]
fn a_side_sees_only_the_grants_it_can_still_get() {
    let mut d = started(json!({ "galaxyId": "spec-bonus", "gameplay": { "startingUnits": 20 } }));
    // b2 (gun-tier grant) is B's from the start: B never gets it while it holds b2, A could by taking it.
    assert!(!planet_has_grant(&d, Side::B, "b2"));
    assert!(planet_has_grant(&d, Side::A, "b2"));
    // n1's grant is a Rebel unit: the Empire never sees it, the Rebels do, before and after taking n1.
    assert!(!planet_has_grant(&d, Side::B, "n1"));
    assert!(planet_has_grant(&d, Side::A, "n1"));
    d.order(Side::A, "a2").unwrap();
    d.confirm_both();
    d.order(Side::A, "n1").unwrap();
    d.confirm_both();
    assert!(
        planet_has_grant(&d, Side::A, "n1"),
        "a conquered planet's grant applies, so it stays"
    );
}

/// True when the side's commander sees a grant row on `planet`.
fn planet_has_grant(d: &Driver, side: Side, planet: &str) -> bool {
    let viewer = gc_domain::Viewer::Seat(PlayerId::new(d.commander_seat(side)));
    let view = d.campaign.view(viewer, d.now());
    let row = view
        .planets
        .iter()
        .find(|row| row.id.as_str() == planet)
        .unwrap();
    row.bonuses
        .iter()
        .any(|bonus| matches!(bonus, gc_domain::BonusView::Grant { .. }))
}

/// True when the side has `item` among its unlock-mode unlocks.
fn unlocked(d: &Driver, side: Side, item: &str) -> bool {
    d.campaign
        .economy(side)
        .unlocks()
        .iter()
        .any(|id| id.as_str() == item)
}

/// Copies of `item` the side's shop shows as owned, or `None` when the side's catalog has no such unit.
fn owned_in_shop(d: &Driver, side: Side, item: &str) -> Option<u32> {
    let viewer = gc_domain::Viewer::Seat(PlayerId::new(d.commander_seat(side)));
    let shop = d.campaign.view(viewer, d.now()).shop?;
    shop.items.into_iter().find_map(|row| match row {
        gc_domain::ShopItemView::Unit { id, owned, .. } if id.as_str() == item => Some(owned),
        _ => None,
    })
}

#[test]
#[ignore = "Republic vs Rebels is parked (its EraLock is not shipped), so no campaign can use it"]
fn a_cross_era_hero_grant_reaches_every_scoped_faction_that_owns_the_world() {
    let both_eras = json!({ "galaxyId": "spec-hero", "factions": { "a": "galactic-republic", "b": "rebel-alliance" } });
    let d = started(both_eras);
    assert_eq!(owned_in_shop(&d, Side::A, "yoda"), Some(0));
    assert_eq!(owned_in_shop(&d, Side::B, "yoda"), Some(0));
}

#[test]
fn a_hero_grant_skips_a_scoped_faction_that_does_not_fight() {
    let one_era = json!({ "galaxyId": "spec-hero", "factions": { "a": "rebel-alliance", "b": "galactic-empire" } });
    let d = started(one_era);
    assert_eq!(owned_in_shop(&d, Side::A, "yoda"), Some(0));
    assert_eq!(owned_in_shop(&d, Side::B, "yoda"), None);
}

#[test]
fn a_winner_who_captures_a_battle_income_world_gets_its_bonus_on_that_battle() {
    let mut d = started(
        json!({ "galaxyId": "spec-bonus", "gameplay": { "lossReward": 0, "rounding": { "step": 1, "mode": "nearest" } } }),
    );
    ground_invasion_of_b2(&mut d);
    let before = d.credits(Side::A);
    d.report(Side::A).unwrap();
    assert_eq!(d.credits(Side::A) - before, 375);
}

#[test]
fn with_the_shop_off_no_one_sees_a_shop_and_purchases_are_refused() {
    let mut d = started(json!({ "shopEnabled": false }));
    let viewer = gc_domain::Viewer::Seat(PlayerId::new(d.commander_seat(Side::A)));
    assert!(d.campaign.view(viewer, d.now()).shop.is_none());
    assert_eq!(buy(&mut d, Side::A, "rebel-rocket-trooper"), Err(Reject::ShopDisabled));
    let shopping = started(json!({}));
    assert!(owned_in_shop(&shopping, Side::A, "rebel-rocket-trooper").is_some());
}

#[test]
fn shop_purchases_are_refused_outside_planning() {
    let mut d = started(json!({}));
    orbit_at_bcap(&mut d);
    assert_eq!(
        buy(&mut d, Side::A, "rebel-rocket-trooper"),
        Err(Reject::WrongPhase)
    );
}

#[test]
fn consumed_stock_is_debited_but_never_below_zero() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 2 } }));
    buy(&mut d, Side::A, "rebel-rocket-trooper").unwrap();
    orbit_at_bcap(&mut d);
    let mut used = PerSide::<std::collections::BTreeMap<String, u32>>::default();
    used[Side::A].insert("rebel-rocket-trooper".into(), 9);
    d.ok(
        0,
        Command::ReportBattle {
            winner: Side::A,
            report: Report {
                used,
                ..Report::default()
            },
        },
    );
    assert_eq!(pool(&d, Side::A, "rebel-rocket-trooper"), 0);
}

#[test]
fn in_capital_mode_taking_the_enemy_capital_wins_and_after_game_over_nothing_moves() {
    let mut d = started(json!({ "winCondition": "capital" }));
    d.order(Side::B, "b2").unwrap();
    d.confirm_both();
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    assert_eq!(fight(&d), Some(("bcap".to_owned(), Side::A, Stage::Ground)));
    d.report(Side::A).unwrap();
    assert_eq!(d.campaign.winner(), Some(Side::A));
    let frozen = (
        d.campaign.board().clone(),
        d.credits(Side::A),
        d.credits(Side::B),
    );
    assert_eq!(d.confirm(Side::A), Err(Reject::WrongPhase));
    assert_eq!(
        buy(&mut d, Side::A, "rebel-rocket-trooper"),
        Err(Reject::WrongPhase)
    );
    assert_eq!(d.report(Side::B), Err(Reject::WrongPhase));
    assert_eq!(d.player(1, Command::CallElection), Err(Reject::WrongPhase));
    d.system(Command::Tick).unwrap();
    assert_eq!(
        (
            d.campaign.board().clone(),
            d.credits(Side::A),
            d.credits(Side::B)
        ),
        frozen
    );
}

#[test]
fn owning_every_capturable_world_wins_and_waypoints_do_not_count() {
    let mut d = started(json!({}));
    d.order(Side::A, "a2").unwrap();
    d.order(Side::B, "b2").unwrap();
    d.confirm_both();
    d.order(Side::B, "w1").unwrap();
    d.order(Side::A, "n1").unwrap();
    d.confirm_both();
    d.order(Side::A, "b2").unwrap();
    d.confirm_both();
    d.report(Side::A).unwrap();
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    d.report(Side::A).unwrap();
    assert_eq!(
        (d.campaign.winner(), d.phase(), d.owner("w1")),
        (Some(Side::A), PhaseName::GameOver, None)
    );
}

/// A started 1v1 on the shipyard, trade hub, and recruitment center galaxy.
fn yard() -> Driver {
    started(json!({ "galaxyId": "spec-yard", "gameplay": { "startingUnits": 2, "respawnTurns": 0 } }))
}

#[test]
fn an_owned_shipyard_cuts_the_price_of_every_ship() {
    let mut d = started(json!({ "galaxyId": "spec-yard", "gameplay": { "startingUnits": 2 } }));
    let base = d.campaign.snapshot().factions[Side::A].ship_cost;
    assert_eq!(d.campaign.market(Side::A).ship_price(base).get(), 1500);
    assert_eq!(d.campaign.market(Side::B).ship_price(base), base);
    let before = d.credits(Side::A);
    d.ok(
        0,
        Command::BuyShip {
            planet: planet("a2"),
        },
    );
    assert_eq!(before - d.credits(Side::A), 1500);
}

#[test]
fn shipyard_discounts_stack_once_another_is_captured() {
    let mut d = yard();
    d.order(Side::A, "a2").unwrap();
    d.confirm_both();
    d.order(Side::A, "n1").unwrap();
    d.confirm_both();
    let base = d.campaign.snapshot().factions[Side::A].ship_cost;
    assert_eq!(d.campaign.market(Side::A).ship_percent_off(), 70);
    assert_eq!(d.campaign.market(Side::A).ship_price(base).get(), 900);
}

#[test]
fn a_trade_hub_pays_its_owner_every_turn() {
    let mut d = yard();
    let before = (d.credits(Side::A), d.credits(Side::B));
    d.confirm_both();
    assert_eq!(d.credits(Side::A), before.0 + 250);
    assert_eq!(d.credits(Side::B), before.1);
    d.confirm_both();
    assert_eq!(d.credits(Side::A), before.0 + 500);
}

#[test]
fn a_recruitment_center_adds_its_amount_to_every_pack_of_its_unit() {
    let mut d = yard();
    buy(&mut d, Side::A, "rebel-rocket-trooper").unwrap();
    assert_eq!(pool(&d, Side::A, "rebel-rocket-trooper"), 10);
    buy(&mut d, Side::A, "rebel-rocket-trooper").unwrap();
    assert_eq!(pool(&d, Side::A, "rebel-rocket-trooper"), 20);
}

/// The number and unit of the `item` recruitment center the side sees on `planet`.
fn center_row(d: &Driver, side: Side, planet: &str, item: &str) -> Option<(u32, bool)> {
    let viewer = gc_domain::Viewer::Seat(PlayerId::new(d.commander_seat(side)));
    let view = d.campaign.view(viewer, d.now());
    let row = view.planets.iter().find(|row| row.id.as_str() == planet)?;
    row.bonuses.iter().find_map(|bonus| match bonus {
        gc_domain::BonusView::RecruitmentCenter { item_id, amount, in_percent, .. } if item_id.as_str() == item => Some((*amount, *in_percent)),
        _ => None,
    })
}

// spec-packs gives A two 25% rocket trooper centers, on acap and a2.
#[test]
fn percent_recruitment_centers_add_up_on_the_players_pack_and_the_bot_pack() {
    let gameplay = json!({ "startingUnits": 20, "packScaling": { "reinforcements": { "base": 8, "perPlayer": 0 }, "bots": { "reinforcements": 10 } } });
    let mut d = started(json!({ "galaxyId": "spec-packs", "gameplay": gameplay }));
    buy(&mut d, Side::A, "rebel-rocket-trooper").unwrap();
    assert_eq!(pool(&d, Side::A, "rebel-rocket-trooper"), 12, "50% of 8, not 25% of 25%");
    assert_eq!(bot_pool(&d, Side::A, "rebel-rocket-trooper"), 15, "50% of the bot pack of 10");
    assert_eq!(center_row(&d, Side::A, "a2", "rebel-rocket-trooper"), Some((25, true)));
    assert_eq!(center_row(&d, Side::A, "a2", "rebel-wookiee-warrior"), Some((3, false)));
}

#[test]
fn a_granted_pack_is_as_large_as_a_bought_one_with_percent_centers() {
    let gameplay = json!({ "startingUnits": 20, "packScaling": { "reinforcements": { "base": 8, "perPlayer": 0 }, "bots": { "reinforcements": 10 } } });
    let d = holding_the_grant_world("spec-packs", gameplay);
    assert_eq!(owned_in_shop(&d, Side::A, "rebel-rocket-trooper"), Some(12));
    assert_eq!(bot_owned_in_shop(&d, Side::A, "rebel-rocket-trooper"), Some(15));
}

#[test]
fn a_recruitment_center_written_before_percents_adds_the_same_spawns_to_any_pack() {
    let gameplay = json!({ "startingUnits": 2, "packScaling": { "reinforcements": { "base": 20, "perPlayer": 0 } } });
    let mut d = started(json!({ "galaxyId": "spec-yard", "gameplay": gameplay }));
    buy(&mut d, Side::A, "rebel-rocket-trooper").unwrap();
    assert_eq!(pool(&d, Side::A, "rebel-rocket-trooper"), 22);
}

#[test]
fn a_recruitment_center_is_hidden_only_while_its_units_category_is_on_unlock() {
    // a2's recruitment center adds rocket troopers, a reinforcement.
    let all_unlock = json!({ "reinforcement": "unlock", "vehicle": "unlock", "hero": "unlock" });
    let heroes_unlock = json!({ "reinforcement": "count", "vehicle": "unlock", "hero": "unlock" });
    for (modes, shown) in [(all_unlock, false), (heroes_unlock, true)] {
        let d = started(
            json!({ "galaxyId": "spec-yard", "gameplay": { "modes": modes, "startingUnits": 1 } }),
        );
        let viewer = gc_domain::Viewer::Seat(PlayerId::new(d.commander_seat(Side::A)));
        let view = d.campaign.view(viewer, d.now());
        let a2 = view
            .planets
            .iter()
            .find(|planet| planet.id.as_str() == "a2")
            .unwrap();
        let has_center = a2
            .bonuses
            .iter()
            .any(|bonus| matches!(bonus, gc_domain::BonusView::RecruitmentCenter { .. }));
        assert_eq!(has_center, shown);
    }
}

#[test]
fn a_last_ship_respawns_at_the_shipyard_nearest_where_it_died() {
    let mut d = yard();
    ground_invasion_of_b2(&mut d);
    d.report(Side::B).unwrap();
    assert_eq!(d.ship_planets(Side::A), [Some("n1".to_owned())]);
}

#[test]
fn a_last_ship_respawns_at_the_capital_even_though_the_capital_sells_no_ships() {
    // spec-hero has capitals and no shipyards.
    let mut d = started(json!({ "galaxyId": "spec-hero", "gameplay": { "respawnTurns": 0 } }));
    orbit_at_bcap(&mut d);
    d.report(Side::B).unwrap();
    assert_eq!(d.ship_planets(Side::A), [Some("acap".to_owned())]);
}

#[test]
fn a_last_ship_respawns_at_the_capital_when_it_is_nearer_than_any_shipyard() {
    let mut d = yard();
    orbit_at_bcap(&mut d);
    d.report(Side::B).unwrap();
    assert_eq!(d.ship_planets(Side::A), [Some("acap".to_owned())]);
}

/// The host reports `winner` with a fixed stat line for seat 0, as a re-sent report would repeat it.
fn fixed_report(winner: Side) -> Command {
    let row = PlayerStat { player: PlayerId::new(0), kills: Some(3), assists: None, eliminations: 3, deaths: 1, score: Some(900), placement: None };
    Command::ReportBattle { winner, report: Report { duration_seconds: Some(420.0), players: vec![row], fight: Some(0), ..Report::default() } }
}

/// A report re-sent after a reconnect must not settle the turn's next fight.
#[test]
fn a_re_sent_report_for_a_settled_fight_does_not_settle_the_next_fight_of_the_turn() {
    let mut d = started(json!({}));
    d.order(Side::A, "bcap").unwrap();
    d.order(Side::B, "acap").unwrap();
    d.confirm_both();
    d.ok(0, fixed_report(Side::B));
    assert_eq!(fight(&d), Some(("acap".to_owned(), Side::B, Stage::Ground)), "arrange: b's move starts a second fight");
    let _ = d.player(0, fixed_report(Side::B));
    assert_eq!(fight(&d), Some(("acap".to_owned(), Side::B, Stage::Ground)), "a re-sent report settled the next fight");
    assert_eq!(d.campaign.stats().history().len(), 1);
    assert_eq!(d.owner("acap"), Some(Side::A));
}

/// Two report rows for one seat count as one battle in its totals.
#[test]
fn duplicate_rows_for_one_seat_count_one_battle_for_it() {
    let mut d = started(json!({}));
    orbit_at_bcap(&mut d);
    let row = PlayerStat { player: PlayerId::new(0), kills: Some(1), assists: None, eliminations: 1, deaths: 0, score: Some(100), placement: None };
    d.ok(0, Command::ReportBattle { winner: Side::A, report: Report { players: vec![row, row], ..Report::default() } });
    let score = d.campaign.stats().score(PlayerId::new(0));
    assert_eq!(score.battles_played, 1, "duplicate rows double-count battles played");
    assert_eq!(score.placements.len(), 1, "duplicate rows double-count placements");
    assert_eq!((score.battles_won, score.battles_lost), (1, 0), "duplicate rows double-count wins");
}

/// Shop pool and purchase counters saturate on huge recruitment packs.
#[test]
fn huge_recruitment_packs_saturate_the_shop_counters_instead_of_overflowing() {
    let mut d = started(json!({ "galaxyId": "spec-overflow", "gameplay": { "startingUnits": 20 } }));
    buy(&mut d, Side::B, "empire-rocket-trooper").unwrap();
    let second = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| buy(&mut d, Side::B, "empire-rocket-trooper")));
    assert!(second.is_ok(), "a second huge pack overflows the shop counters");
    assert_eq!(pool(&d, Side::B, "empire-rocket-trooper"), u32::MAX);
    assert_eq!(d.campaign.economy(Side::B).progress("empire-rocket-trooper").bought, u32::MAX);
}

/// BuyItem after End turn is refused, as BuyShip is.
#[test]
fn a_shop_item_cannot_be_bought_after_the_commander_ended_the_turn() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 10 } }));
    d.confirm(Side::A).unwrap();
    assert_eq!(buy(&mut d, Side::A, "rebel-rocket-trooper"), Err(Reject::TurnEnded), "bought an item after End turn");
}

/// The rung side's gun-tier upgrade stands at, grants included.
fn gun_rung(d: &Driver, side: Side) -> u32 {
    let Some(gc_domain::CatalogItem::Upgrade(upgrade)) = d.campaign.snapshot().catalogs[side].find("gun-tier") else {
        panic!("gun-tier is an upgrade")
    };
    d.campaign.market(side).effective_rung(upgrade, d.campaign.economy(side))
}

/// Losing a grant world removes only the granted rung.
#[test]
fn losing_a_grant_world_keeps_the_rung_the_side_paid_for_above_the_grant() {
    let mut d = started(json!({ "galaxyId": "spec-bonus", "gameplay": { "startingUnits": 20 } }));
    ground_invasion_of_b2(&mut d);
    d.report(Side::A).unwrap();
    assert_eq!(gun_rung(&d, Side::A), 1, "arrange: taking b2 grants the first gun rung");
    buy(&mut d, Side::A, "gun-tier").unwrap();
    assert_eq!(gun_rung(&d, Side::A), 2, "arrange: a paid second rung");
    d.order(Side::B, "b2").unwrap();
    d.confirm_both();
    d.report(Side::B).unwrap();
    assert_eq!(d.owner("b2"), Some(Side::B), "arrange: b retook the grant world");
    assert_eq!(gun_rung(&d, Side::A), 2, "losing the grant world dropped the rung the side paid for");
}

/// The shop toggle leaves ship buying and turn income alone.
#[test]
fn with_the_shop_off_ships_can_still_be_bought_and_credits_still_accrue() {
    let mut d = started(json!({ "galaxyId": "spec-yard", "shopEnabled": false, "gameplay": { "startingUnits": 2 } }));
    assert!(d.player(0, Command::BuyShip { planet: planet("a2") }).is_ok(), "the shop off blocks ship buying");
    let before = d.credits(Side::A);
    d.confirm_both();
    assert_eq!(d.credits(Side::A), before + 250, "the shop off stops the trade hub income");
}
/// The side's bot quota of an item.
fn bot_pool(d: &Driver, side: Side, item: &str) -> u32 {
    d.campaign.economy(side).bot_pool().get(item).copied().unwrap_or(0)
}

#[test]
fn a_human_side_buy_adds_the_players_pack_and_the_bot_pack_to_two_quotas() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 5, "packScaling": { "bots": { "reinforcements": 7 } } } }));
    buy(&mut d, Side::A, "rebel-rocket-trooper").unwrap();
    assert_eq!(pool(&d, Side::A, "rebel-rocket-trooper"), 8, "the players' pack");
    assert_eq!(bot_pool(&d, Side::A, "rebel-rocket-trooper"), 7, "the bot pack");
    let row = d.campaign.economy(Side::A).progress("rebel-rocket-trooper");
    assert_eq!((row.bought_this_round, row.bot_bought_this_round), (8, 7), "both counted for this round");
}

#[test]
fn a_human_side_vehicle_buy_adds_the_bot_vehicle_pack_to_the_bot_quota() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 20, "packScaling": { "bots": { "vehicles": 3 } } } }));
    buy(&mut d, Side::A, "rebel-at-rt").unwrap();
    assert_eq!(bot_pool(&d, Side::A, "rebel-at-rt"), 3, "the bot vehicle pack");
    assert_eq!(d.campaign.economy(Side::A).progress("rebel-at-rt").bot_bought_this_round, 3);
}

#[test]
fn bots_on_a_human_side_never_get_heroes_from_a_buy() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 20 } }));
    buy(&mut d, Side::A, "luke").unwrap();
    assert!(d.campaign.economy(Side::A).bot_pool().is_empty());
}

#[test]
fn the_ai_side_buys_the_bot_pack_into_its_one_stock() {
    let mut s = Driver::started(&Options {
        play: gc_domain::Play::Singleplayer,
        seats: vec![seat(0, Side::A)],
        settings: with_empty_loadout(json!({ "gameplay": { "startingUnits": 20, "packScaling": { "bots": { "reinforcements": 9, "vehicles": 3 } } } })),
        ..Options::default()
    });
    s.send(gc_domain::Actor::Ai(Side::B), Command::BuyItem { item: Driver::slug("empire-rocket-trooper") }).unwrap();
    s.send(gc_domain::Actor::Ai(Side::B), Command::BuyItem { item: Driver::slug("empire-at-st") }).unwrap();
    assert_eq!(pool(&s, Side::B, "empire-rocket-trooper"), 9);
    assert_eq!(pool(&s, Side::B, "empire-at-st"), 3);
    assert_eq!(bot_pool(&s, Side::B, "empire-rocket-trooper"), 0, "an AI side has no separate bot quota");
}

#[test]
fn bot_quota_that_died_is_debited_from_the_bot_quota_only() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 5, "packScaling": { "bots": { "reinforcements": 10 } } } }));
    buy(&mut d, Side::A, "rebel-rocket-trooper").unwrap();
    orbit_at_bcap(&mut d);
    let mut used = PerSide::<std::collections::BTreeMap<String, u32>>::default();
    used[Side::A].insert("rebel-rocket-trooper".into(), 1);
    let mut bot_used = PerSide::<std::collections::BTreeMap<String, u32>>::default();
    bot_used[Side::A].insert("rebel-rocket-trooper".into(), 6);
    d.ok(0, Command::ReportBattle { winner: Side::A, report: Report { used, bot_used, ..Report::default() } });
    assert_eq!(pool(&d, Side::A, "rebel-rocket-trooper"), 7);
    assert_eq!(bot_pool(&d, Side::A, "rebel-rocket-trooper"), 4);
}

/// Each `StockLost` in `events` as side, stock owner, item, and count.
fn losses(events: &[gc_domain::Event]) -> Vec<(Side, gc_domain::StockOwner, &str, u32)> {
    events
        .iter()
        .filter_map(|event| match event {
            gc_domain::Event::StockLost { side, owner, item, count, .. } => Some((*side, *owner, item.as_str(), *count)),
            _ => None,
        })
        .collect()
}

#[test]
fn a_battle_reports_player_and_bot_losses_apart() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 5, "packScaling": { "bots": { "reinforcements": 10 } } } }));
    buy(&mut d, Side::A, "rebel-rocket-trooper").unwrap();
    orbit_at_bcap(&mut d);
    let mut used = PerSide::<std::collections::BTreeMap<String, u32>>::default();
    used[Side::A].insert("rebel-rocket-trooper".into(), 5);
    let mut bot_used = PerSide::<std::collections::BTreeMap<String, u32>>::default();
    bot_used[Side::A].insert("rebel-rocket-trooper".into(), 6);
    let events = d.ok(0, Command::ReportBattle { winner: Side::A, report: Report { used, bot_used, ..Report::default() } });
    assert_eq!(
        losses(&events),
        [(Side::A, gc_domain::StockOwner::Players, "rebel-rocket-trooper", 5), (Side::A, gc_domain::StockOwner::Bots, "rebel-rocket-trooper", 6)]
    );
}

#[test]
fn a_reported_loss_counts_only_what_the_stock_held() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 5 } }));
    buy(&mut d, Side::A, "rebel-rocket-trooper").unwrap();
    let held = pool(&d, Side::A, "rebel-rocket-trooper");
    orbit_at_bcap(&mut d);
    let mut used = PerSide::<std::collections::BTreeMap<String, u32>>::default();
    used[Side::A].insert("rebel-rocket-trooper".into(), held + 4);
    used[Side::A].insert("luke".into(), 1);
    let events = d.ok(0, Command::ReportBattle { winner: Side::A, report: Report { used, ..Report::default() } });
    assert_eq!(losses(&events), [(Side::A, gc_domain::StockOwner::Players, "rebel-rocket-trooper", held)]);
}

#[test]
fn a_stock_loss_is_seen_by_its_own_side_only() {
    let event = gc_domain::Event::StockLost {
        side: Side::A,
        owner: gc_domain::StockOwner::Players,
        item: Driver::slug("rebel-rocket-trooper"),
        name: "Rocket Trooper".into(),
        count: 1,
    };
    assert!(event.visible_to(Some(Side::A)));
    assert!(!event.visible_to(Some(Side::B)));
    assert!(!event.visible_to(None));
}

/// Item ids of the bonuses side A's commander sees on planet `id`.
fn bonus_items(d: &Driver, id: &str) -> Vec<String> {
    let view = d.campaign.view(gc_domain::Viewer::Commander(Side::A), d.now());
    let planet = view.planets.iter().find(|planet| planet.id.as_str() == id).expect("the planet is in the view");
    planet.bonuses.iter().filter_map(|bonus| serde_json::to_value(bonus).ok()?.get("itemId")?.as_str().map(str::to_owned)).collect()
}

/// The first count-mode reinforcement in a side's catalog.
fn first_trooper(d: &Driver, side: Side) -> String {
    d.campaign.snapshot().catalogs[side]
        .items
        .iter()
        .find_map(|item| match item {
            gc_domain::CatalogItem::Unit(unit) if unit.category == gc_content::ItemCategory::Reinforcements => Some(unit.id.as_str().to_owned()),
            _ => None,
        })
        .expect("a reinforcement in the catalog")
}

#[test]
fn each_planning_phase_is_kept_in_the_sides_ledger() {
    let mut d = started(json!({ "gameplay": { "startingUnits": 5 } }));
    let trooper = first_trooper(&d, Side::A);
    let opened = d.campaign.economy(Side::A).ledger().to_vec();
    assert!(matches!(opened.as_slice(), [record] if record.turn == 1 && record.closed.is_none()), "turn 1 is open: {opened:?}");
    let before = opened[0].troops_before;
    buy(&mut d, Side::A, &trooper).unwrap();
    let economy = d.campaign.economy(Side::A);
    let (spent, stock) = (economy.progress(&trooper).spent, pool(&d, Side::A, &trooper));
    d.confirm_both();
    let ledger = d.campaign.economy(Side::A).ledger();
    let close = ledger[0].closed.expect("turn 1 closed when planning ended");
    assert_eq!(close.troops, before + stock, "the pack bought is in stock at close");
    assert_eq!(close.troops_spent, spent);
    assert!(ledger.len() == 2 && ledger[1].turn == 2 && ledger[1].closed.is_none(), "turn 2 opened: {ledger:?}");
}

#[test]
fn an_economy_saved_without_a_ledger_still_loads() {
    let d = started(json!({}));
    let mut saved = serde_json::to_value(d.campaign.economy(Side::A)).unwrap();
    saved.as_object_mut().unwrap().remove("ledger").expect("the ledger is saved");
    let loaded: gc_domain::Economy = serde_json::from_value(saved).unwrap();
    assert_eq!(loaded.ledger(), &[] as &[gc_domain::TurnRecord], "an old save starts with an empty ledger");
}
