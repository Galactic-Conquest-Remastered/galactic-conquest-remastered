//! Loading a save: the game goes back, the people at the table stay as they are.

mod support;

use gc_content::Side;
use gc_domain::{Command, Event, HostStatus, Phase, PhaseName, PlayerId};
use serde_json::{Value, json};
use support::{Driver, Options, seat};

/// Three seats: the host and a partner on side `a`, one opponent on side `b`.
fn table() -> Driver {
    Driver::started(&Options { seats: vec![seat(0, Side::A), seat(1, Side::B), seat(2, Side::A)], ..Options::default() })
}

/// Loads `saved` into the running campaign, as the server does.
fn load(d: &mut Driver, saved: &gc_domain::Campaign) -> Vec<Event> {
    let now = d.now();
    d.campaign.restore(saved.clone(), "Before Hoth", now)
}

/// The seat numbers still in the campaign.
fn seats(d: &Driver) -> Vec<u32> {
    d.campaign.roster().iter().map(|(player, _)| player.get()).collect()
}

/// A settings patch.
fn patch(value: Value) -> Command {
    let Value::Object(map) = value else { panic!("patch must be an object") };
    Command::EditSettings { patch: map }
}

#[test]
fn the_game_goes_back_to_the_save_and_the_only_news_is_that_it_loaded() {
    let mut d = table();
    let saved = d.campaign.clone();
    d.confirm_both();
    d.confirm_both();
    assert_eq!(d.campaign.turn().number, 3);

    let events = load(&mut d, &saved);

    assert_eq!(events, vec![Event::SaveLoaded { name: "Before Hoth".to_owned() }]);
    assert_eq!(d.campaign.turn().number, 1);
    assert_eq!(d.ship_planets(Side::A), vec![Some("acap".to_owned())]);
    assert_eq!(d.phase(), PhaseName::Planning);
}

#[test]
fn a_loaded_game_plays_on() {
    let mut d = table();
    let saved = d.campaign.clone();
    d.confirm_both();
    load(&mut d, &saved);
    d.confirm_both();
    assert_eq!(d.campaign.turn().number, 2);
}

#[test]
fn settings_that_may_change_during_a_campaign_stay_as_they_are() {
    let mut d = table();
    let saved = d.campaign.clone();
    d.ok(0, patch(json!({ "name": "Echo Base", "maxPlayers": 6, "lateJoin": "player-chooses" })));

    load(&mut d, &saved);

    let settings = &d.campaign.meta().settings;
    assert_eq!((settings.name.as_str(), settings.max_players), ("Echo Base", 6));
    assert_eq!(serde_json::to_value(settings.late_join).unwrap(), "player-chooses");
}

#[test]
fn a_seat_removed_since_the_save_stays_gone_and_gives_up_its_office() {
    // The host plays side `b`, so it can remove side `a`'s commander.
    let players = vec![seat(0, Side::A), seat(1, Side::B), seat(2, Side::A)];
    let mut d = Driver::started(&Options { seats: players, host: Some(1), ..Options::default() });
    let commander = d.commander_seat(Side::A);
    let partner = 2 - commander;
    let saved = d.campaign.clone();
    d.ok(1, Command::Kick { player: PlayerId::new(commander) });

    load(&mut d, &saved);

    let mut left = vec![1, partner];
    left.sort_unstable();
    assert_eq!(seats(&d), left);
    assert_eq!(d.commander(Side::A), Some(PlayerId::new(partner)), "the side is left without its commander");
    d.confirm_both();
}

#[test]
fn a_seat_that_was_only_left_offline_is_still_there_after_a_load() {
    let mut d = table();
    let saved = d.campaign.clone();
    d.ok(2, Command::Leave);

    load(&mut d, &saved);

    assert_eq!(seats(&d), vec![0, 1, 2]);
    assert!(d.campaign.roster().get(PlayerId::new(2)).is_some_and(|player| !player.connected));
}

#[test]
fn a_player_who_joined_after_the_save_keeps_their_seat_and_side() {
    let mut d = table();
    let saved = d.campaign.clone();
    d.join_offline(3).unwrap();
    d.presence(3, true);
    let side = d.side_of(3);

    load(&mut d, &saved);

    assert_eq!(seats(&d), vec![0, 1, 2, 3]);
    assert_eq!(d.side_of(3), side);
    d.confirm_both();
}

#[test]
fn a_banned_player_stays_banned() {
    let mut d = table();
    let saved = d.campaign.clone();
    d.ok(0, Command::Ban { player: PlayerId::new(2) });
    let bans = d.campaign.clone();

    load(&mut d, &saved);

    assert!(!seats(&d).contains(&2));
    assert_eq!(serde_json::to_value(&d.campaign).unwrap()["bans"], serde_json::to_value(&bans).unwrap()["bans"]);
}

#[test]
fn a_campaign_that_has_ended_comes_back() {
    let mut d = table();
    let saved = d.campaign.clone();
    d.system(Command::EndByHost { name: None }).unwrap();
    assert!(d.campaign.meta().ended.is_some());

    load(&mut d, &saved);

    assert!(d.campaign.meta().ended.is_none());
    d.confirm_both();
}

#[test]
fn a_battle_in_the_save_waits_to_be_started_again() {
    let mut d = table();
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    assert_eq!(d.phase(), PhaseName::Battle);
    let saved = d.campaign.clone();

    load(&mut d, &saved);

    let Phase::Battle { host, .. } = &d.campaign.turn().phase else { panic!("the battle is gone") };
    assert!(matches!(host, HostStatus::Failed { message } if message.contains("Start the battle again")), "{host:?}");
}

#[test]
fn the_planning_clock_waits_for_the_host_after_a_load() {
    let mut d = table();
    let saved = d.campaign.clone();
    d.advance(30_000);

    load(&mut d, &saved);

    let turn = serde_json::to_value(d.campaign.turn()).unwrap();
    assert_eq!(turn["phase"]["clock"]["timer"]["cause"], "host", "{turn}");
}

#[test]
fn a_started_campaign_takes_the_unlocked_settings_and_a_load_keeps_them() {
    let mut d = table();
    let saved = d.campaign.clone();
    let changed = json!({
        "botFillTeams": true, "botFillCapacity": false, "allowAiReinforcements": false, "comebackAfterLosses": 1,
        "gameplay": { "lossReward": 0.9, "defendReward": 0.2, "conquerPercent": 10, "turnSeconds": 90, "respawnTurns": 3,
                      "elections": { "immunityTurns": 4 } },
    });
    d.ok(0, patch(changed));
    let after = d.campaign.meta().settings.clone();
    assert_eq!((after.gameplay.turn_seconds, after.gameplay.respawn_turns, after.gameplay.elections.immunity_turns), (90, 3, 4));

    load(&mut d, &saved);

    assert_eq!(d.campaign.meta().settings, after);
}

#[test]
fn a_started_campaign_keeps_its_setup_locked() {
    let locked = [
        json!({ "winCondition": "capitals" }),
        json!({ "shopEnabled": false }),
        json!({ "gameplay": { "maxShips": 5 } }),
        json!({ "gameplay": { "startingUnits": 9 } }),
        json!({ "gameplay": { "winReward": 3 } }),
        json!({ "gameplay": { "modes": { "hero": "unlock" } } }),
    ];
    for change in locked {
        let mut d = table();
        let before = d.campaign.clone();
        assert!(d.player(0, patch(change.clone())).is_err(), "{change}");
        assert_eq!(d.campaign, before, "{change}");
    }
}

#[test]
fn a_new_turn_timer_applies_to_the_turn_held_after_a_reload() {
    let mut d = table();
    d.system(Command::Reload).unwrap();
    d.ok(0, patch(json!({ "gameplay": { "turnSeconds": 60 } })));
    d.ok(0, Command::ResumeClock);

    d.advance(59_999);
    d.system(Command::Tick).unwrap();
    assert_eq!(d.campaign.turn().number, 1);
    d.advance(1);
    d.system(Command::Tick).unwrap();
    assert_eq!(d.campaign.turn().number, 2, "the held turn kept its old time");
}
