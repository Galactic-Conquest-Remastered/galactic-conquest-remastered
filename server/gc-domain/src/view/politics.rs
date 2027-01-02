//! Office views: the viewer's election and hand-over choices, both commander rows, and the latest succession notice.

use std::collections::BTreeMap;

use gc_content::Side;
use serde::Serialize;

use crate::campaign::Campaign;
use crate::health::{Health, HealthStatus, commander_link_is_bad};
use crate::ids::{Millis, PlayerId};
use crate::office::{CallBlock, Contest, HandOverBlock, SuccessionReason, call_cutoff_seconds, electorate, petition_threshold, quorum};

/// One ballot candidate.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CandidateView {
    /// Seat.
    pub id: PlayerId,
    /// Name.
    pub name: String,
    /// Campaign eliminations.
    pub eliminations: u32,
    /// Campaign deaths.
    pub deaths: u32,
    /// Votes so far during a ballot, or the final count after it closed; who voted for whom stays hidden.
    pub votes_visible: Option<u32>,
    /// True for the incumbent.
    pub is_incumbent: bool,
}

/// A teammate the commander may hand the office to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SuccessorView {
    /// Seat.
    pub id: PlayerId,
    /// Name.
    pub name: String,
    /// Campaign eliminations.
    pub eliminations: u32,
    /// Campaign deaths.
    pub deaths: u32,
}

/// The viewer side's election.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ElectionView {
    /// `idle`, `petition`, or `ballot`.
    pub status: &'static str,
    /// Players standing.
    pub standing_count: u32,
    /// Standers needed to open a ballot.
    pub standing_need: u32,
    /// Connected players who may vote.
    pub eligible_voters: u32,
    /// Ballots needed for a valid result.
    pub quorum: u32,
    /// When the ballot closes.
    pub ballot_ends_at: Option<Millis>,
    /// Ballot length.
    pub ballot_total_seconds: u32,
    /// Commander seat.
    pub commander: Option<PlayerId>,
    /// Commander name.
    pub commander_name: Option<String>,
    /// Candidates of the running ballot, or of the last one after it closed.
    pub candidates: Vec<CandidateView>,
    /// The viewer's own ballot.
    pub my_ballot: Option<PlayerId>,
    /// True when the viewer may still put their name on the running ballot.
    pub can_join_ballot: bool,
    /// Petition minimum.
    pub petition_minimum: u32,
    /// Connected players on the side.
    pub team_player_count: u32,
    /// Why a petition cannot be called now.
    pub call_block: Option<CallBlock>,
    /// Turn immunity ends.
    pub immune_until_turn: u32,
    /// Turn the call cooldown ends.
    pub cooldown_until_turn: u32,
    /// True while vote counts are shown: during a ballot and after it closed.
    pub show_live_tallies: bool,
    /// Seconds the turn clock must have left to call a petition; `None` when the turn has no time limit.
    pub call_cutoff_seconds: Option<u32>,
    /// Last result: winner name and whether quorum was met.
    pub last_result: Option<(Option<String>, bool)>,
    /// The last result's winner seat, so notices tell apart two players with one name.
    pub last_winner: Option<PlayerId>,
    /// Why the commander cannot hand over now.
    pub hand_over_block: Option<HandOverBlock>,
    /// Who the viewer may hand the office to; empty unless they command the side.
    pub successors: Vec<SuccessorView>,
}

/// One side's commander row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CommanderRow {
    /// Commander seat.
    pub player: Option<PlayerId>,
    /// Commander name.
    pub name: Option<String>,
    /// True when the side ended its turn.
    pub done: bool,
    /// Connection health.
    pub health: Health,
    /// Whole seconds before an automatic hand-over.
    pub grace_seconds_left: Option<u64>,
    /// True when the link is bad enough to flag.
    pub bad_connection: bool,
}

/// The latest change of commander without a ballot on the viewer's side.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SuccessionView {
    /// Episode key for dismiss tracking.
    pub key: String,
    /// Departed commander name.
    pub previous_name: String,
    /// New commander seat.
    pub successor: PlayerId,
    /// New commander name.
    pub successor_name: String,
    /// True when the viewer is the successor.
    pub is_you: bool,
    /// Why.
    pub reason: SuccessionReason,
    /// Turn.
    pub turn: u32,
}

impl Campaign {
    /// The election of `side` for one of its seats.
    pub(super) fn election_view(&self, side: Side, me: Option<PlayerId>) -> ElectionView {
        let office = self.office(side);
        let rules = &self.meta().settings.gameplay.elections;
        let active = self.roster().active(side).len();
        let contest = ContestFacts::of(office.contest());
        let show_live_tallies = contest.status == "ballot" || (contest.status == "idle" && office.last_result().is_some());
        ElectionView {
            status: contest.status,
            standing_count: narrow(contest.standing),
            standing_need: narrow(petition_threshold(self.roster(), side, office.commander(), rules)),
            eligible_voters: narrow(electorate(self.roster(), side, office.commander()).len()),
            quorum: narrow(quorum(self.roster(), side, office.commander(), rules)),
            ballot_ends_at: contest.ends_at,
            ballot_total_seconds: rules.ballot_seconds,
            commander: office.commander(),
            commander_name: office.commander().map(|id| self.seat_name(id)),
            candidates: self.candidate_views(side, &contest, show_live_tallies),
            my_ballot: me.and_then(|me| contest.ballots.and_then(|ballots| ballots.get(&me).copied())),
            can_join_ballot: me.is_some_and(|me| office.can_join_ballot(me)),
            petition_minimum: rules.petition_minimum,
            team_player_count: narrow(active),
            call_block: office.call_block(self.roster(), side, rules, self.turn().number),
            immune_until_turn: office.immune_until_turn(),
            cooldown_until_turn: office.cooldown_until_turn(),
            show_live_tallies,
            call_cutoff_seconds: (self.turn_seconds() > 0).then(|| call_cutoff_seconds(rules)),
            last_result: office.last_result().map(|result| (result.winner.map(|id| self.seat_name(id)), result.quorum_met)),
            last_winner: office.last_result().and_then(|result| result.winner),
            hand_over_block: office.hand_over_block(self.roster(), side),
            successors: me.filter(|me| office.is_commander(*me)).map_or_else(Vec::new, |me| self.successor_views(side, me)),
        }
    }

    /// The teammates `commander` may hand the office to.
    fn successor_views(&self, side: Side, commander: PlayerId) -> Vec<SuccessorView> {
        self.successors(side, commander)
            .map(|id| {
                let score = self.stats().score(id);
                SuccessorView { id, name: self.seat_name(id), eliminations: score.eliminations, deaths: score.deaths }
            })
            .collect()
    }

    /// The candidates on the open ballot with their votes so far, or those of the last result while its tallies are shown.
    fn candidate_views(&self, side: Side, contest: &ContestFacts<'_>, show_live_tallies: bool) -> Vec<CandidateView> {
        let office = self.office(side);
        let (shown, tallies) = match contest.ballots {
            Some(ballots) => (contest.candidates.clone(), Some(live_tallies(&contest.candidates, ballots))),
            None => {
                let last = office.last_result().filter(|_| show_live_tallies).map(|result| result.tallies.clone());
                (last.as_ref().map(|tallies| tallies.keys().copied().collect()).unwrap_or_default(), last)
            }
        };
        shown
            .into_iter()
            .map(|id| {
                let score = self.stats().score(id);
                CandidateView {
                    id,
                    name: self.seat_name(id),
                    eliminations: score.eliminations,
                    deaths: score.deaths,
                    votes_visible: tallies.as_ref().map(|tallies| tallies.get(&id).copied().unwrap_or(0)),
                    is_incumbent: office.commander() == Some(id),
                }
            })
            .collect()
    }

    /// A seat's display name, or its id when it has left.
    pub(crate) fn seat_name(&self, id: PlayerId) -> String {
        self.roster().get(id).map_or_else(|| id.to_string(), |player| player.name.clone())
    }

    /// The commander row of `side` at `now`.
    pub(super) fn commander_row(&self, side: Side, now: Millis) -> CommanderRow {
        let commander = self.office(side).commander();
        let player = commander.and_then(|id| self.roster().get(id));
        let mut health = player.map(|player| player.health).unwrap_or_default();
        if player.is_some_and(|player| !player.connected) && health.status == HealthStatus::Good {
            health.status = HealthStatus::Disconnected;
        }
        let grace = u64::from(self.meta().settings.gameplay.elections.commander_disconnect_grace_seconds) * 1000;
        let grace_seconds_left = health.losing_since.map(|since| since.plus_millis(grace).since(now).div_ceil(1000));
        CommanderRow {
            player: commander,
            name: player.map(|player| player.name.clone()).or_else(|| commander.map(|id| id.to_string())),
            done: self.orders(side).done(),
            health,
            grace_seconds_left: commander.and(grace_seconds_left),
            bad_connection: commander.is_some() && commander_link_is_bad(&health),
        }
    }

    /// The latest succession on `side` for one of its seats.
    pub(super) fn succession_view(&self, side: Side, me: Option<PlayerId>) -> Option<SuccessionView> {
        let record = self.office(side).succession()?;
        Some(SuccessionView {
            key: format!("{side}:{}:{}", record.at.get(), record.successor),
            previous_name: record.previous_name.clone(),
            successor: record.successor,
            successor_name: record.successor_name.clone(),
            is_you: me == Some(record.successor),
            reason: record.reason,
            turn: record.turn,
        })
    }
}

/// The open contest of an office, flattened for the view.
struct ContestFacts<'a> {
    status: &'static str,
    standing: usize,
    candidates: Vec<PlayerId>,
    ballots: Option<&'a BTreeMap<PlayerId, PlayerId>>,
    ends_at: Option<Millis>,
}

impl<'a> ContestFacts<'a> {
    /// Reads the status, standing count, ballot, and close time of a contest.
    fn of(contest: &'a Contest) -> Self {
        match contest {
            Contest::Idle => Self { status: "idle", standing: 0, candidates: Vec::new(), ballots: None, ends_at: None },
            Contest::Petition { standing, .. } => {
                Self { status: "petition", standing: standing.len(), candidates: Vec::new(), ballots: None, ends_at: None }
            }
            Contest::Ballot { candidates, ballots, ends_at, standing, .. } => Self {
                status: "ballot",
                standing: standing.len(),
                candidates: candidates.clone(),
                ballots: Some(ballots),
                ends_at: Some(*ends_at),
            },
        }
    }
}

/// Votes per candidate from the ballots cast so far.
fn live_tallies(candidates: &[PlayerId], ballots: &BTreeMap<PlayerId, PlayerId>) -> BTreeMap<PlayerId, u32> {
    let mut tallies: BTreeMap<PlayerId, u32> = candidates.iter().map(|id| (*id, 0)).collect();
    for choice in ballots.values() {
        if let Some(count) = tallies.get_mut(choice) {
            *count += 1;
        }
    }
    tallies
}

/// A count as a `u32`.
fn narrow(count: usize) -> u32 {
    u32::try_from(count).unwrap_or(u32::MAX)
}
