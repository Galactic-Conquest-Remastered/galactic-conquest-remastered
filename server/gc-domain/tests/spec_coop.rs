//! Co-op: a team of humans on one side, the AI on the other.

mod support;

use gc_content::Side;
use gc_domain::{Actor, Campaign, Command, Cx, Hosting, Millis, PhaseName, Play, PlayerId, Reject, Settings};
use rand::SeedableRng as _;
use rand_chacha::ChaCha8Rng;
use serde_json::{Map, Value, json};
use support::{Driver, Options, Seat, alternating, seat};

/// Co-op options: `humans` seats on side `a`, host first, over `settings`.
fn options(humans: u32, settings: Value) -> Options {
    let seats: Vec<Seat> = (0..humans).map(|id| seat(id, Side::A)).collect();
    Options { play: Play::Coop, seats, settings, ..Options::default() }
}

/// A started co-op campaign with a ground of one planning turn.
fn started(humans: u32, settings: Value) -> Driver {
    Driver::started(&options(humans, settings))
}

/// Marches the team onto the AI's capital and ends both turns, so a battle is on.
fn into_battle(d: &mut Driver) {
    d.order(Side::A, "bcap").unwrap();
    d.confirm(Side::A).unwrap();
    d.send(Actor::Ai(Side::B), Command::ConfirmTurn).unwrap();
    assert_eq!(d.phase(), PhaseName::Battle);
}

/// A settings patch.
fn patch(value: Value) -> Command {
    let Value::Object(map) = value else { panic!("patch must be an object") };
    Command::EditSettings { patch: map }
}

/// The side seat `id` is on.
fn side_of(d: &Driver, id: u32) -> Option<Side> {
    d.campaign.roster().get(PlayerId::new(id)).unwrap().side
}

#[test]
fn every_joiner_takes_the_teams_side_and_the_ai_side_takes_nobody() {
    let mut d = Driver::lobby(&options(3, json!({})));
    assert_eq!((side_of(&d, 0), side_of(&d, 1), side_of(&d, 2)), (Some(Side::A), Some(Side::A), Some(Side::A)));
    assert_eq!(d.campaign.ai_sides(), vec![Side::B]);
    assert_eq!(d.player(1, Command::SwitchSide { side: Side::B }), Err(Reject::AiSide));
    let moved = Command::AssignSide { player: PlayerId::new(1), side: Some(Side::B) };
    assert_eq!(d.player(0, moved), Err(Reject::AiSide));
    d.ok(0, Command::AssignSide { player: PlayerId::new(1), side: None });
    assert_eq!(side_of(&d, 1), None);
}

#[test]
fn the_host_moves_the_whole_team_and_the_ai_takes_the_other_side() {
    let mut d = Driver::lobby(&options(2, json!({})));
    assert_eq!(d.player(1, Command::SetCoopSide { side: Side::B }), Err(Reject::NotAllowed));
    d.ok(0, Command::SetCoopSide { side: Side::B });
    assert_eq!((side_of(&d, 0), side_of(&d, 1)), (Some(Side::B), Some(Side::B)));
    assert_eq!((d.campaign.coop_side(), d.campaign.ai_sides()), (Some(Side::B), vec![Side::A]));
    d.ok(0, Command::Start { commanders: gc_content::PerSide::default() });
    assert_eq!(d.commander(Side::B), Some(PlayerId::new(0)));
    assert_eq!(d.commander(Side::A), None, "the AI side has no human commander");
    assert_eq!(d.player(0, Command::SetCoopSide { side: Side::A }), Err(Reject::WrongPhase));
}

#[test]
fn only_a_co_op_campaign_has_a_team_side_to_move() {
    let mut d = Driver::lobby(&Options { seats: alternating(2), ..Options::default() });
    assert_eq!(d.player(0, Command::SetCoopSide { side: Side::B }), Err(Reject::NotAllowed));
    assert_eq!(d.campaign.coop_side(), None);
}

#[test]
fn the_host_may_start_alone() {
    let d = started(1, json!({}));
    assert_eq!(d.commander(Side::A), Some(PlayerId::new(0)));
    assert_eq!(d.phase(), PhaseName::Planning);
}

#[test]
fn the_team_holds_half_of_max_players() {
    let mut d = Driver::lobby(&options(2, json!({ "maxPlayers": 4 })));
    assert_eq!(d.join_offline(2), Err(Reject::Full));
}

#[test]
fn a_late_joiner_takes_the_teams_side_whatever_the_late_join_setting() {
    let mut d = started(1, json!({ "lateJoin": "player-chooses" }));
    d.join_offline(5).unwrap();
    assert_eq!(side_of(&d, 5), Some(Side::A));
}

#[test]
fn planning_waits_for_the_team_and_never_for_the_ai() {
    let mut d = started(1, json!({}));
    assert!(d.campaign.waiting_for().is_empty());
    d.presence(0, false);
    assert_eq!(d.campaign.waiting_for(), vec![Side::A]);
}

#[test]
fn turns_are_timed_and_the_ai_earns_its_income_setting() {
    let d = started(2, json!({ "aiIncomePercent": 300 }));
    assert!(d.campaign.turn_seconds() > 0);
    assert!(d.campaign.next_deadline().is_some());
    assert_eq!((d.campaign.credit_percent(Side::A), d.campaign.credit_percent(Side::B)), (100, 300));
}

#[test]
fn a_commander_alone_in_the_match_may_surrender() {
    let mut d = started(1, json!({}));
    into_battle(&mut d);
    d.ok(0, Command::Surrender);
    assert_eq!(d.campaign.stats().history().last().map(|record| record.winner), Some(Side::B));
}

#[test]
fn nobody_may_surrender_once_someone_else_is_connected() {
    let mut d = started(2, json!({}));
    into_battle(&mut d);
    assert_eq!(d.player(0, Command::Surrender), Err(Reject::NotAlone));
    assert_eq!(d.player(1, Command::Surrender), Err(Reject::NotCommander));
    d.presence(1, false);
    d.ok(0, Command::Surrender);
}

#[test]
fn pack_sizes_follow_the_team_not_the_average_of_both_sides() {
    assert_eq!(started(4, json!({})).campaign.turn().pack_players, 4);
    let pvp = Driver::started(&Options { seats: alternating(4), ..Options::default() });
    assert_eq!(pvp.campaign.turn().pack_players, 2);
}

#[test]
fn co_op_cannot_turn_bot_fill_off() {
    let off = json!({ "botFillTeams": false, "botFillCapacity": false });
    let mut d = Driver::lobby(&options(1, json!({})));
    assert!(matches!(d.player(0, patch(off.clone())), Err(Reject::BadSettings(_))));

    let content = support::content();
    let mut all: Map<String, Value> = off.as_object().unwrap().clone();
    all.insert("galaxyId".to_owned(), json!("spec-line"));
    let settings = Settings::from_json(&Value::Object(all), &content).unwrap();
    let mut rng = ChaCha8Rng::seed_from_u64(1);
    let cx = Cx { now: Millis::new(0), rng: &mut rng, content: &content };
    let hosting = Hosting { mods_editable: true, play: Play::Coop };
    assert!(Campaign::new(settings, hosting, &cx).is_err());
}
