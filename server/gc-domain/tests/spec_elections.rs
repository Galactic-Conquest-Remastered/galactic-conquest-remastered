//! Ported spec (server/src/game/spec/elections): petitions, ballots, quorum, ties, immunity, succession, hand-over.

mod support;

use gc_content::{PerSide, Side};
use gc_domain::{
    CallBlock, Command, Contest, Decision, Event, HandOverBlock, Health, HealthStatus, Millis, PlayerId, Reject, SuccessionReason, Viewer,
};
use serde_json::{Value, json};
use support::{Driver, Options, seat};

/// Ballot length in milliseconds.
const BALLOT_MS: u64 = 30_000;

/// `per_side` players each side: a = 0, 2, 4..., b = 1, 3, 5...; 0 commands a, 1 commands b.
fn teams(per_side: u32, gameplay: &Value) -> Driver {
    let seats = (0..per_side * 2)
        .map(|id| seat(id, if id % 2 == 0 { Side::A } else { Side::B }))
        .collect();
    let mut d = Driver::lobby(&Options {
        seats,
        settings: json!({ "gameplay": gameplay }),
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

/// Seat 2 calls a petition on side a and the given seats stand.
fn petition(d: &mut Driver, standers: &[u32]) {
    d.ok(2, Command::CallElection);
    for id in standers {
        d.ok(*id, Command::Stand);
    }
}

/// Lets the ballot run out and closes it with a tick.
fn close_ballot(d: &mut Driver) {
    d.advance(BALLOT_MS);
    d.system(Command::Tick).unwrap();
}

/// Casts a ballot.
fn vote(d: &mut Driver, voter: u32, candidate: u32) {
    d.ok(
        voter,
        Command::CastBallot {
            candidate: PlayerId::new(candidate),
        },
    );
}

/// Side a's contest status name.
fn status(d: &Driver) -> &'static str {
    match d.campaign.office(Side::A).contest() {
        Contest::Idle => "idle",
        Contest::Petition { .. } => "petition",
        Contest::Ballot { .. } => "ballot",
    }
}

/// The last ballot's winner seat and decision on side a.
fn last(d: &Driver) -> (Option<u32>, Decision) {
    let result = d.campaign.office(Side::A).last_result().unwrap();
    (result.winner.map(PlayerId::get), result.decision)
}

#[test]
fn a_connected_player_may_call_a_petition_during_planning() {
    let mut d = teams(4, &json!({}));
    d.ok(2, Command::CallElection);
    assert_eq!(status(&d), "petition");
}

#[test]
fn a_petition_needs_petition_minimum_connected_players() {
    let mut d = teams(2, &json!({}));
    d.system(Command::Presence {
        player: PlayerId::new(0),
        connected: false,
    })
    .unwrap();
    assert_eq!(
        d.player(2, Command::CallElection),
        Err(Reject::ElectionBlocked(CallBlock::TeamTooSmall))
    );
}

#[test]
fn a_petition_needs_a_full_ballot_plus_ten_seconds_left_on_the_turn_clock() {
    let gameplay = json!({ "turnSeconds": 60 });
    let mut d = teams(4, &gameplay);
    d.advance(20_000);
    d.ok(2, Command::CallElection);
    let mut e = teams(4, &gameplay);
    e.advance(20_001);
    assert_eq!(
        e.player(2, Command::CallElection),
        Err(Reject::ElectionBlocked(CallBlock::TooLate))
    );
    let mut untimed = teams(4, &json!({ "turnSeconds": 0 }));
    untimed.advance(600_000);
    untimed.ok(2, Command::CallElection);
}

#[test]
fn only_one_contest_runs_per_side() {
    let mut d = teams(4, &json!({}));
    d.ok(2, Command::CallElection);
    assert_eq!(
        d.player(4, Command::CallElection),
        Err(Reject::ElectionBlocked(CallBlock::Active))
    );
}

#[test]
fn the_ballot_opens_at_the_petition_bar() {
    let mut d = teams(4, &json!({}));
    petition(&mut d, &[2]);
    assert_eq!(status(&d), "petition");
    d.ok(4, Command::Stand);
    assert_eq!(status(&d), "ballot");
    let mut big = teams(16, &json!({}));
    petition(&mut big, &[2, 4, 6, 8, 10, 12]);
    assert_eq!(status(&big), "petition", "40% of 16 is 7");
    big.ok(14, Command::Stand);
    assert_eq!(status(&big), "ballot");
}

/// The quorum percentage also sets how many must stand.
#[test]
fn the_quorum_percentage_sets_the_petition_bar() {
    let mut d = teams(8, &json!({ "elections": { "quorumPercent": 75 } }));
    petition(&mut d, &[2, 4, 6, 8, 10]);
    assert_eq!(status(&d), "petition", "75% of 8 is 6");
    d.ok(12, Command::Stand);
    assert_eq!(status(&d), "ballot");
}

/// The commander may not vote in the ballot on their own office.
#[test]
fn the_commander_cannot_vote() {
    let mut d = teams(4, &json!({}));
    petition(&mut d, &[2, 4, 6]);
    let ballot = Command::CastBallot { candidate: PlayerId::new(0) };
    assert_eq!(d.player(0, ballot), Err(Reject::CommanderCannot));
}

/// At 100% the stands and ballots needed stop at everyone but the commander.
#[test]
fn the_quorum_is_capped_at_those_who_can_take_part() {
    let mut d = teams(4, &json!({ "elections": { "quorumPercent": 100 } }));
    petition(&mut d, &[2, 4, 6]);
    assert_eq!(status(&d), "ballot");
    vote(&mut d, 2, 2);
    vote(&mut d, 4, 2);
    vote(&mut d, 6, 2);
    close_ballot(&mut d);
    assert_eq!(last(&d), (Some(2), Decision::Plurality));
}

/// A side of three can fill a ballot: both players besides the commander stand.
#[test]
fn a_side_of_three_can_open_a_ballot() {
    let mut d = teams(3, &json!({}));
    petition(&mut d, &[2, 4]);
    assert_eq!(status(&d), "ballot");
}

#[test]
fn standing_twice_counts_once() {
    let mut d = teams(4, &json!({}));
    petition(&mut d, &[2, 2]);
    assert_eq!(status(&d), "petition");
}

#[test]
fn petitions_are_refused_outside_planning() {
    let mut d = teams(4, &json!({}));
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    assert_eq!(d.player(2, Command::CallElection), Err(Reject::WrongPhase));
}

#[test]
fn a_declared_battle_cancels_an_open_petition_and_starts_the_cooldown() {
    let mut d = teams(4, &json!({}));
    petition(&mut d, &[2]);
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    assert_eq!(status(&d), "idle");
    d.report(Side::B).unwrap();
    assert_eq!(d.campaign.turn().number, 2);
    assert!(
        d.player(2, Command::CallElection).is_ok(),
        "the one-turn cooldown is over on turn 2"
    );
}

#[test]
fn the_ballot_lists_the_incumbent_first_then_every_stander() {
    let mut d = teams(6, &json!({}));
    petition(&mut d, &[2, 4, 6]);
    assert_eq!(candidates(&d), [0, 2, 4, 6]);
}

/// A teammate may put their name on a running ballot; votes and the deadline stay as they were.
#[test]
fn a_teammate_joins_a_running_ballot_without_resetting_votes_or_the_clock() {
    let mut d = teams(6, &json!({}));
    petition(&mut d, &[2, 4, 6]);
    vote(&mut d, 4, 2);
    let deadline = d.campaign.office(Side::A).ballot_deadline();
    d.advance(10_000);
    d.ok(8, Command::Stand);
    d.ok(8, Command::Stand);
    assert_eq!(candidates(&d), [0, 2, 4, 6, 8], "the joiner is listed once, last");
    assert_eq!(d.campaign.office(Side::A).ballot_deadline(), deadline, "joining moved the deadline");
    vote(&mut d, 10, 8);
    let Contest::Ballot { ballots, .. } = d.campaign.office(Side::A).contest() else { panic!("no ballot") };
    assert_eq!(ballots.get(&PlayerId::new(4)), Some(&PlayerId::new(2)), "joining dropped an earlier vote");
    assert_eq!(d.player(0, Command::Stand), Err(Reject::CommanderCannot), "the commander joined against themselves");
}

/// Only seats that are neither the commander nor already listed see Join ballot.
#[test]
fn the_view_offers_join_ballot_only_to_unlisted_teammates() {
    let mut d = teams(6, &json!({}));
    let can_join = |d: &Driver, id: u32| d.campaign.office(Side::A).can_join_ballot(PlayerId::new(id));
    assert!(!can_join(&d, 8), "join offered with no ballot");
    petition(&mut d, &[2, 4, 6]);
    assert!(can_join(&d, 8), "an unlisted teammate cannot join");
    assert!(!can_join(&d, 2), "a listed candidate can join again");
    assert!(!can_join(&d, 0), "the commander can join");
}

#[test]
fn ballots_accept_listed_candidates_until_the_deadline_and_never_enemies() {
    let mut d = teams(4, &json!({}));
    petition(&mut d, &[2, 4, 6]);
    vote(&mut d, 6, 2);
    vote(&mut d, 6, 4);
    assert_eq!(
        d.player(
            6,
            Command::CastBallot {
                candidate: PlayerId::new(1)
            }
        ),
        Err(Reject::NotACandidate)
    );
    assert_eq!(
        d.player(
            1,
            Command::CastBallot {
                candidate: PlayerId::new(0)
            }
        ),
        Err(Reject::NoBallot)
    );
    d.advance(BALLOT_MS);
    assert_eq!(
        d.player(
            6,
            Command::CastBallot {
                candidate: PlayerId::new(2)
            }
        ),
        Err(Reject::NoBallot)
    );
}

#[test]
fn a_tick_before_the_deadline_leaves_the_ballot_open() {
    let mut d = teams(4, &json!({}));
    petition(&mut d, &[2, 4, 6]);
    d.advance(BALLOT_MS - 1);
    d.system(Command::Tick).unwrap();
    assert_eq!(status(&d), "ballot");
}

#[test]
fn below_quorum_the_incumbent_stays() {
    let mut d = teams(4, &json!({}));
    petition(&mut d, &[2, 4, 6]);
    vote(&mut d, 6, 2);
    close_ballot(&mut d);
    assert_eq!(last(&d), (Some(0), Decision::QuorumFailed));
    d.confirm_both();
    assert_eq!(d.commander_seat(Side::A), 0);
}

#[test]
fn quorum_is_met_by_two_of_four_and_the_winner_takes_office_next_planning_window() {
    let mut d = teams(4, &json!({}));
    petition(&mut d, &[2, 4, 6]);
    vote(&mut d, 6, 2);
    vote(&mut d, 4, 2);
    close_ballot(&mut d);
    assert_eq!(last(&d), (Some(2), Decision::Plurality));
    assert_eq!(d.commander_seat(Side::A), 0);
    d.confirm_both();
    assert_eq!(d.commander_seat(Side::A), 2);
}

#[test]
fn ties_go_to_the_incumbent_then_to_the_earliest_stander() {
    let mut d = teams(4, &json!({}));
    petition(&mut d, &[2, 4, 6]);
    vote(&mut d, 6, 2);
    vote(&mut d, 4, 0);
    close_ballot(&mut d);
    assert_eq!(last(&d), (Some(0), Decision::TieIncumbent));
    let mut e = teams(4, &json!({}));
    petition(&mut e, &[4, 2, 6]);
    vote(&mut e, 6, 2);
    vote(&mut e, 4, 4);
    close_ballot(&mut e);
    assert_eq!(last(&e), (Some(4), Decision::TieEarliest));
}

#[test]
fn ballots_of_players_who_disconnected_before_the_close_do_not_count() {
    let mut d = teams(4, &json!({}));
    petition(&mut d, &[2, 4, 6]);
    vote(&mut d, 6, 2);
    vote(&mut d, 4, 2);
    d.system(Command::Presence {
        player: PlayerId::new(4),
        connected: false,
    })
    .unwrap();
    d.system(Command::Presence {
        player: PlayerId::new(6),
        connected: false,
    })
    .unwrap();
    close_ballot(&mut d);
    assert_eq!(last(&d).1, Decision::QuorumFailed);
}

#[test]
fn a_newly_seated_commander_is_immune_for_immunity_turns_and_loses_their_shop_vote() {
    let mut d = teams(4, &json!({}));
    d.ok(
        2,
        Command::ShopVote {
            item: Driver::slug("rebel-rocket-trooper"),
        },
    );
    petition(&mut d, &[2, 4, 6]);
    vote(&mut d, 6, 2);
    vote(&mut d, 4, 2);
    close_ballot(&mut d);
    d.confirm_both();
    assert!(
        d.campaign
            .economy(Side::A)
            .votes()
            .get(&PlayerId::new(2))
            .is_none()
    );
    assert_eq!(
        d.player(4, Command::CallElection),
        Err(Reject::ElectionBlocked(CallBlock::Immunity))
    );
    d.confirm_both();
    assert_eq!(
        d.player(4, Command::CallElection),
        Err(Reject::ElectionBlocked(CallBlock::Immunity))
    );
    d.confirm_both();
    assert_eq!(d.campaign.turn().number, 4);
    assert!(d.player(4, Command::CallElection).is_ok());
}

#[test]
fn ballot_voting_stays_open_through_the_battle_phase() {
    let mut d = teams(4, &json!({}));
    petition(&mut d, &[2, 4, 6]);
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    assert!(
        d.player(
            6,
            Command::CastBallot {
                candidate: PlayerId::new(2)
            }
        )
        .is_ok()
    );
}

#[test]
fn a_commander_who_leaves_is_replaced_by_a_connected_teammate_and_the_change_is_recorded() {
    let mut d = teams(4, &json!({}));
    d.ok(0, Command::Leave);
    let next = d.commander_seat(Side::A);
    assert!([2, 4, 6].contains(&next));
    let succession = d.campaign.office(Side::A).succession().unwrap();
    assert_eq!(
        (succession.previous, succession.successor),
        (PlayerId::new(0), PlayerId::new(next))
    );
}

#[test]
fn a_commander_disconnected_past_grace_is_replaced_by_the_tick() {
    let mut d = teams(4, &json!({}));
    let losing = Health {
        status: HealthStatus::Losing,
        losing_since: Some(d.now()),
        ..Health::default()
    };
    d.system(Command::Presence {
        player: PlayerId::new(0),
        connected: false,
    })
    .unwrap();
    d.system(Command::Health {
        player: PlayerId::new(0),
        health: losing,
    })
    .unwrap();
    d.advance(4_999);
    d.system(Command::Tick).unwrap();
    assert_eq!(d.commander_seat(Side::A), 0, "still inside the 5 s grace");
    d.advance(1);
    d.system(Command::Tick).unwrap();
    assert!([2, 4, 6].contains(&d.commander_seat(Side::A)));
}

#[test]
fn a_one_player_faction_keeps_its_only_player_as_commander_even_disconnected() {
    let mut d = Driver::started(&Options::default());
    let lost = Health {
        status: HealthStatus::Disconnected,
        losing_since: Some(Millis::new(0)),
        ..Health::default()
    };
    d.system(Command::Presence {
        player: PlayerId::new(0),
        connected: false,
    })
    .unwrap();
    d.system(Command::Health {
        player: PlayerId::new(0),
        health: lost,
    })
    .unwrap();
    d.advance(60_000);
    d.system(Command::Tick).unwrap();
    d.system(Command::Presence {
        player: PlayerId::new(0),
        connected: true,
    })
    .unwrap();
    d.confirm_both();
    assert_eq!(d.commander(Side::A), Some(PlayerId::new(0)));
}

#[test]
fn a_disconnected_player_takes_over_a_side_only_once_they_reconnect() {
    let mut d = teams(2, &json!({}));
    d.system(Command::Presence { player: PlayerId::new(2), connected: false }).unwrap();
    d.ok(0, Command::Leave);
    assert_eq!(d.commander(Side::A), None);
    d.system(Command::Presence { player: PlayerId::new(2), connected: true }).unwrap();
    assert_eq!(d.commander(Side::A), Some(PlayerId::new(2)));
}

/// ensure_solo keeps an offline commander only inside the disconnect grace.
#[test]
fn an_offline_commander_past_grace_does_not_keep_the_office_from_the_lone_connected_teammate() {
    let mut d = teams(2, &json!({}));
    let gone = Health { status: HealthStatus::Disconnected, losing_since: None, ..Health::default() };
    d.system(Command::Health { player: PlayerId::new(0), health: gone }).unwrap();
    d.presence(0, false);
    d.system(Command::Tick).unwrap();
    assert_eq!(d.commander(Side::A), Some(PlayerId::new(2)), "an offline commander past grace keeps the office forever");
}

/// Side a's ballot candidates.
fn candidates(d: &Driver) -> Vec<u32> {
    match d.campaign.office(Side::A).contest() {
        Contest::Ballot { candidates, .. } => candidates.iter().map(|id| id.get()).collect(),
        _ => Vec::new(),
    }
}

/// Opens a ballot of 0, 2 and 4 on side a with two votes for 2, then lets the host or seat 2 act.
fn drop_candidate_two(act: impl FnOnce(&mut Driver)) -> Driver {
    let mut d = teams(4, &json!({}));
    petition(&mut d, &[2, 4, 6]);
    vote(&mut d, 4, 2);
    vote(&mut d, 6, 2);
    act(&mut d);
    d
}

/// Asserts seat 2 is off the ballot and does not win it.
fn assert_candidate_two_dropped(mut d: Driver, how: &str) {
    assert!(!candidates(&d).contains(&2), "a candidate who {how} stays on the ballot");
    close_ballot(&mut d);
    assert_ne!(last(&d).0, Some(2), "a candidate who {how} wins the ballot");
}

/// A candidate who leaves cannot stay on or win the ballot.
#[test]
fn a_candidate_who_leaves_is_dropped_from_the_ballot() {
    let d = drop_candidate_two(|d| {
        d.ok(2, Command::Leave);
    });
    assert_candidate_two_dropped(d, "left");
}

/// A kicked candidate cannot stay on or win the ballot.
#[test]
fn a_kicked_candidate_is_dropped_from_the_ballot() {
    let d = drop_candidate_two(|d| {
        d.ok(0, Command::Kick { player: PlayerId::new(2) });
    });
    assert_candidate_two_dropped(d, "was kicked");
}

/// A candidate moved off the side cannot stay on or win the ballot.
#[test]
fn a_candidate_moved_to_the_other_side_is_dropped_from_the_ballot() {
    let d = drop_candidate_two(|d| {
        d.ok(0, Command::AssignSide { player: PlayerId::new(2), side: Some(Side::B) });
    });
    assert_candidate_two_dropped(d, "moved side");
}

/// The commander may not open a petition against their own office.
#[test]
fn the_commander_cannot_call_a_petition_against_themselves() {
    let mut d = teams(4, &json!({}));
    assert!(d.player(0, Command::CallElection).is_err(), "the commander petitioned against themselves");
    assert_eq!(status(&d), "idle");
}

/// The commander may not stand in a petition against their own office.
#[test]
fn the_commander_cannot_stand_in_a_petition_against_themselves() {
    let mut d = teams(4, &json!({}));
    petition(&mut d, &[]);
    assert!(d.player(0, Command::Stand).is_err(), "the commander stood against themselves");
    let Contest::Petition { standing, .. } = d.campaign.office(Side::A).contest() else { panic!("no petition") };
    assert!(standing.is_empty(), "the commander counts as a stander");
}

/// A petition that never reached a ballot ends with its turn.
#[test]
fn an_open_petition_expires_at_the_end_of_a_turn_without_a_battle() {
    let mut d = teams(4, &json!({}));
    petition(&mut d, &[2]);
    d.confirm_both();
    assert_eq!(d.campaign.turn().number, 2, "arrange: the turn ended without a battle");
    assert_eq!(status(&d), "idle", "an unresolved petition outlived its turn");
}

/// The command naming `successor`.
fn hand_over(successor: u32) -> Command {
    Command::HandOver { successor: PlayerId::new(successor) }
}

/// Opens a ballot on side a and closes it with `winner` voted for, so they wait to be seated.
fn win_ballot(d: &mut Driver, winner: u32) {
    petition(d, &[2, 4, 6]);
    for voter in [2, 4, 6] {
        vote(d, voter, winner);
    }
    close_ballot(d);
}

#[test]
fn a_commander_hands_the_office_to_a_connected_teammate_at_once() {
    let mut d = teams(4, &json!({}));
    d.ok(0, hand_over(4));
    assert_eq!(d.commander_seat(Side::A), 4);
    assert_eq!(status(&d), "idle");
}

#[test]
fn a_hand_over_records_who_gave_the_office_to_whom() {
    let mut d = teams(4, &json!({}));
    d.ok(0, hand_over(4));
    let record = d.campaign.office(Side::A).succession().unwrap();
    assert_eq!(
        (record.previous, record.successor, record.reason),
        (PlayerId::new(0), PlayerId::new(4), SuccessionReason::Handover)
    );
}

#[test]
fn a_hand_over_announces_the_change() {
    let mut d = teams(4, &json!({}));
    let events = d.player(0, hand_over(4)).unwrap();
    assert!(events.contains(&Event::CommanderReplaced {
        side: Side::A,
        previous: PlayerId::new(0),
        successor: PlayerId::new(4),
        reason: SuccessionReason::Handover,
    }));
}

#[test]
fn the_former_commander_keeps_playing_and_may_call_an_election() {
    let mut d = teams(4, &json!({}));
    d.ok(0, hand_over(4));
    d.ok(0, Command::CallElection);
    assert_eq!(status(&d), "petition");
}

#[test]
fn only_the_commander_may_hand_over() {
    let mut d = teams(4, &json!({}));
    assert_eq!(d.player(2, hand_over(4)), Err(Reject::NotCommander));
    assert_eq!(d.commander_seat(Side::A), 0);
}

#[test]
fn the_successor_must_be_another_player_on_the_same_side() {
    let mut d = teams(4, &json!({}));
    for successor in [0, 1, 3, 99] {
        assert_eq!(d.player(0, hand_over(successor)), Err(Reject::BadSuccessor), "seat {successor}");
    }
}

#[test]
fn a_disconnected_teammate_cannot_be_named() {
    let mut d = teams(4, &json!({}));
    d.system(Command::Presence { player: PlayerId::new(4), connected: false }).unwrap();
    assert_eq!(d.player(0, hand_over(4)), Err(Reject::BadSuccessor));
}

#[test]
fn a_running_petition_blocks_the_hand_over() {
    let mut d = teams(4, &json!({}));
    d.ok(2, Command::CallElection);
    assert_eq!(d.player(0, hand_over(4)), Err(Reject::HandOverBlocked(HandOverBlock::Election)));
}

#[test]
fn a_running_ballot_blocks_the_hand_over() {
    let mut d = teams(4, &json!({}));
    petition(&mut d, &[2, 4, 6]);
    assert_eq!(d.player(0, hand_over(4)), Err(Reject::HandOverBlocked(HandOverBlock::Election)));
}

#[test]
fn another_players_ballot_win_blocks_the_hand_over_until_they_are_seated() {
    let mut d = teams(4, &json!({}));
    win_ballot(&mut d, 2);
    assert_eq!(d.player(0, hand_over(4)), Err(Reject::HandOverBlocked(HandOverBlock::WinnerWaiting)));
    d.confirm_both();
    assert_eq!(d.commander_seat(Side::A), 2);
}

#[test]
fn a_commander_who_won_their_ballot_may_hand_over_and_the_pick_stays() {
    let mut d = teams(4, &json!({}));
    win_ballot(&mut d, 0);
    d.ok(0, hand_over(4));
    d.confirm_both();
    assert_eq!(d.commander_seat(Side::A), 4);
}

#[test]
fn a_new_commander_by_hand_over_gets_no_immunity() {
    let mut d = teams(4, &json!({}));
    d.ok(0, hand_over(4));
    d.ok(2, Command::CallElection);
}

#[test]
fn leftover_immunity_carries_over_a_hand_over() {
    let mut d = teams(4, &json!({}));
    win_ballot(&mut d, 2);
    d.confirm_both();
    d.ok(2, hand_over(4));
    assert_eq!(d.player(6, Command::CallElection), Err(Reject::ElectionBlocked(CallBlock::Immunity)));
}

#[test]
fn a_hand_over_during_a_battle_takes_effect_at_once() {
    let mut d = teams(4, &json!({}));
    d.order(Side::A, "bcap").unwrap();
    d.confirm_both();
    d.ok(0, hand_over(4));
    assert_eq!(d.commander_seat(Side::A), 4);
}

#[test]
fn planned_orders_and_an_ended_turn_survive_a_hand_over() {
    let mut d = teams(4, &json!({}));
    d.order(Side::A, "bcap").unwrap();
    d.ok(0, Command::ConfirmTurn);
    let orders = d.campaign.orders(Side::A).clone();
    d.ok(0, hand_over(4));
    assert_eq!(d.campaign.orders(Side::A), &orders);
    d.ok(4, Command::ReopenTurn);
}

#[test]
fn a_commander_may_hand_over_while_the_other_side_has_nobody_connected() {
    let mut d = teams(4, &json!({}));
    for id in [1, 3, 5, 7] {
        d.system(Command::Presence { player: PlayerId::new(id), connected: false }).unwrap();
    }
    d.ok(0, hand_over(4));
    assert_eq!(d.commander_seat(Side::A), 4);
}

#[test]
fn a_commander_who_leaves_without_picking_is_replaced_by_the_best_ranked_rule() {
    let mut d = teams(4, &json!({}));
    d.ok(0, Command::Leave);
    let record = d.campaign.office(Side::A).succession().unwrap();
    assert_eq!(record.reason, SuccessionReason::Left);
}

/// The view lists successors to the commander alone and says why a hand-over is blocked.
#[test]
fn the_view_offers_successors_only_to_the_commander() {
    let mut d = teams(4, &json!({}));
    let election = |d: &Driver, viewer: u32| d.campaign.view(Viewer::Seat(PlayerId::new(viewer)), d.now()).election.unwrap();
    assert_eq!((election(&d, 0).successors.len(), election(&d, 2).successors.len()), (3, 0));
    d.ok(2, Command::CallElection);
    assert_eq!(election(&d, 0).hand_over_block, Some(HandOverBlock::Election));
}
