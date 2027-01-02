//! The commander office of a side: who holds it, petitions, timed ballots, and successions.

use std::collections::BTreeMap;
use std::fmt;

use gc_content::{ElectionRules, Side};
use serde::{Deserialize, Serialize};

use crate::ids::{Millis, PlayerId};
use crate::reject::Reject;
use crate::roster::Roster;

/// Seconds the turn clock must have beyond a full ballot for a petition to be called.
pub const CALL_MARGIN_SECONDS: u32 = 10;

/// Why a petition cannot be called right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CallBlock {
    /// A petition or ballot is already running.
    Active,
    /// Too few connected players on the side.
    TeamTooSmall,
    /// The commander was seated too recently.
    Immunity,
    /// A petition failed too recently.
    Cooldown,
    /// The turn clock has less than a ballot plus the margin left.
    TooLate,
}

impl fmt::Display for CallBlock {
    /// Renders the kebab-case reason.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            CallBlock::Active => "active",
            CallBlock::TeamTooSmall => "team-too-small",
            CallBlock::Immunity => "immunity",
            CallBlock::Cooldown => "cooldown",
            CallBlock::TooLate => "too-late",
        })
    }
}

/// Why the commander cannot hand over the office right now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum HandOverBlock {
    /// A petition or ballot is running.
    Election,
    /// Another player won the ballot and takes office next planning window.
    WinnerWaiting,
}

impl fmt::Display for HandOverBlock {
    /// Renders the kebab-case reason.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(match self {
            HandOverBlock::Election => "election",
            HandOverBlock::WinnerWaiting => "winner-waiting",
        })
    }
}

/// How a ballot was decided.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Decision {
    /// One candidate had the most votes.
    Plurality,
    /// Too few voted; the incumbent stays.
    QuorumFailed,
    /// A tie the incumbent was part of.
    TieIncumbent,
    /// A tie broken by who stood first.
    TieEarliest,
}

/// The outcome of the last ballot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BallotResult {
    /// Who takes (or keeps) the office.
    pub winner: Option<PlayerId>,
    /// Votes per candidate.
    pub tallies: BTreeMap<PlayerId, u32>,
    /// True when enough eligible players voted.
    pub quorum_met: bool,
    /// How it was decided.
    pub decision: Decision,
}

/// The running petition or ballot.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum Contest {
    /// Nothing running.
    #[default]
    Idle,
    /// Players are standing to challenge the commander.
    Petition {
        /// Who called it.
        caller: PlayerId,
        /// Turn it was called.
        #[serde(rename = "calledAtTurn")]
        called_at_turn: u32,
        /// Players standing, in the order they stood.
        standing: Vec<PlayerId>,
    },
    /// A timed vote between the incumbent and every challenger who stood or joined.
    Ballot {
        /// Candidates in ballot order (incumbent first).
        candidates: Vec<PlayerId>,
        /// Votes by voter; secret until the result.
        ballots: BTreeMap<PlayerId, PlayerId>,
        /// When voting opened.
        #[serde(rename = "opensAt")]
        opens_at: Millis,
        /// When voting closes.
        #[serde(rename = "endsAt")]
        ends_at: Millis,
        /// Stand order, for breaking ties.
        standing: Vec<PlayerId>,
    },
}

/// Why the office changed hands without a ballot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SuccessionReason {
    /// The commander dropped and stayed gone past the grace period.
    Disconnected,
    /// The commander left the side or the campaign.
    Left,
    /// The commander picked a successor.
    Handover,
}

/// A change of commander without a ballot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Succession {
    /// The departed commander.
    pub previous: PlayerId,
    /// Their name.
    pub previous_name: String,
    /// The new commander.
    pub successor: PlayerId,
    /// Their name.
    pub successor_name: String,
    /// Why it happened.
    pub reason: SuccessionReason,
    /// Turn it happened.
    pub turn: u32,
    /// When it happened.
    pub at: Millis,
}

/// One side's commander office and election state.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Office {
    commander: Option<PlayerId>,
    seated_turn: Option<u32>,
    contest: Contest,
    cooldown_until_turn: u32,
    immune_until_turn: u32,
    pending: Option<PlayerId>,
    last_result: Option<BallotResult>,
    succession: Option<Succession>,
}

impl Office {
    /// The commander, if the office is filled.
    #[must_use]
    pub fn commander(&self) -> Option<PlayerId> {
        self.commander
    }

    /// Turn the commander was seated.
    #[must_use]
    pub fn seated_turn(&self) -> Option<u32> {
        self.seated_turn
    }

    /// The running contest.
    #[must_use]
    pub fn contest(&self) -> &Contest {
        &self.contest
    }

    /// The last ballot result.
    #[must_use]
    pub fn last_result(&self) -> Option<&BallotResult> {
        self.last_result.as_ref()
    }

    /// The ballot winner waiting to be seated next planning window.
    #[must_use]
    pub fn pending(&self) -> Option<PlayerId> {
        self.pending
    }

    /// The last change of commander without a ballot.
    #[must_use]
    pub fn succession(&self) -> Option<&Succession> {
        self.succession.as_ref()
    }

    /// Turn until which petitions are blocked after a seating.
    #[must_use]
    pub fn immune_until_turn(&self) -> u32 {
        self.immune_until_turn
    }

    /// Turn until which petitions are blocked after a failure.
    #[must_use]
    pub fn cooldown_until_turn(&self) -> u32 {
        self.cooldown_until_turn
    }

    /// True when `player` holds the office.
    #[must_use]
    pub fn is_commander(&self, player: PlayerId) -> bool {
        self.commander == Some(player)
    }

    /// Seats `player` as of `turn` (never before turn 1); returns false when they already held it.
    pub fn seat(&mut self, player: PlayerId, turn: u32) -> bool {
        if self.commander == Some(player) {
            return false;
        }
        self.commander = Some(player);
        self.seated_turn = Some(turn.max(1));
        true
    }

    /// Empties the office.
    pub fn vacate(&mut self) {
        self.commander = None;
        self.seated_turn = None;
    }

    /// Records a change of commander without a ballot.
    pub fn record_succession(&mut self, succession: Succession) {
        self.succession = Some(succession);
    }

    /// Why a petition cannot be called now, or `None` when it can.
    #[must_use]
    pub fn call_block(&self, roster: &Roster, side: Side, rules: &ElectionRules, turn: u32) -> Option<CallBlock> {
        if self.contest != Contest::Idle {
            return Some(CallBlock::Active);
        }
        if roster.active(side).len() < usize::try_from(rules.petition_minimum).unwrap_or(usize::MAX) {
            return Some(CallBlock::TeamTooSmall);
        }
        if turn < self.immune_until_turn {
            return Some(CallBlock::Immunity);
        }
        (turn < self.cooldown_until_turn).then_some(CallBlock::Cooldown)
    }

    /// Why the commander cannot hand over now, or `None` when they can.
    #[must_use]
    pub fn hand_over_block(&self, roster: &Roster, side: Side) -> Option<HandOverBlock> {
        if self.contest != Contest::Idle {
            return Some(HandOverBlock::Election);
        }
        let winner = self.pending.filter(|winner| Some(*winner) != self.commander)?;
        roster.get(winner).is_some_and(|player| player.plays_on(side)).then_some(HandOverBlock::WinnerWaiting)
    }

    /// Throws away the ballot winner waiting to be seated.
    pub fn drop_pending(&mut self) {
        self.pending = None;
    }

    /// Opens a petition.
    pub fn call(&mut self, caller: PlayerId, turn: u32) {
        self.contest = Contest::Petition { caller, called_at_turn: turn, standing: Vec::new() };
    }

    /// Adds a challenger: to the petition (opening the ballot once enough stand), or to the running ballot.
    ///
    /// # Errors
    /// Returns [`Reject::NoPetition`] when neither a petition nor a ballot is open, and [`Reject::CommanderCannot`] for the commander.
    pub fn stand(&mut self, player: PlayerId, roster: &Roster, side: Side, rules: &ElectionRules, now: Millis) -> Result<(), Reject> {
        if self.commander == Some(player) {
            return Err(Reject::CommanderCannot);
        }
        match &mut self.contest {
            Contest::Idle => Err(Reject::NoPetition),
            Contest::Ballot { candidates, standing, .. } => {
                if !candidates.contains(&player) {
                    candidates.push(player);
                    standing.push(player);
                }
                Ok(())
            }
            Contest::Petition { standing, .. } => {
                if !standing.contains(&player) {
                    standing.push(player);
                }
                if standing.len() >= petition_threshold(roster, side, self.commander, rules) {
                    let standing = standing.clone();
                    self.open_ballot(standing, rules, now);
                }
                Ok(())
            }
        }
    }

    /// True when `player` could still put their name on the running ballot.
    #[must_use]
    pub fn can_join_ballot(&self, player: PlayerId) -> bool {
        let Contest::Ballot { candidates, .. } = &self.contest else { return false };
        self.commander != Some(player) && !candidates.contains(&player)
    }

    /// Starts the timed ballot: incumbent first, then every stander in stand order.
    fn open_ballot(&mut self, standing: Vec<PlayerId>, rules: &ElectionRules, now: Millis) {
        let mut candidates: Vec<PlayerId> = self.commander.into_iter().collect();
        for id in &standing {
            if !candidates.contains(id) {
                candidates.push(*id);
            }
        }
        let ends_at = now.plus_seconds(rules.ballot_seconds);
        self.contest = Contest::Ballot { candidates, ballots: BTreeMap::new(), opens_at: now, ends_at, standing };
    }

    /// Records a secret ballot.
    ///
    /// # Errors
    /// Returns why the vote is refused: the commander voting, no open ballot, a closed one, or a name not on it.
    pub fn cast(&mut self, voter: PlayerId, candidate: PlayerId, now: Millis) -> Result<(), Reject> {
        let Contest::Ballot { candidates, ballots, ends_at, .. } = &mut self.contest else { return Err(Reject::NoBallot) };
        if *ends_at <= now {
            return Err(Reject::NoBallot);
        }
        if self.commander == Some(voter) {
            return Err(Reject::CommanderCannot);
        }
        if !candidates.contains(&candidate) {
            return Err(Reject::NotACandidate);
        }
        ballots.insert(voter, candidate);
        Ok(())
    }

    /// Closes a ballot whose time is up; the winner waits in `pending` until the next planning window.
    pub fn close_due_ballot(&mut self, roster: &Roster, side: Side, rules: &ElectionRules, now: Millis) -> Option<BallotResult> {
        let Contest::Ballot { candidates, ballots, ends_at, standing, .. } = &self.contest else { return None };
        if *ends_at > now {
            return None;
        }
        let eligible = electorate(roster, side, self.commander);
        let mut tallies: BTreeMap<PlayerId, u32> = candidates.iter().map(|id| (*id, 0)).collect();
        let mut cast = 0;
        for (voter, choice) in ballots {
            if eligible.contains(voter) && candidates.contains(choice) {
                *tallies.entry(*choice).or_default() += 1;
                cast += 1;
            }
        }
        let result = if cast < quorum(roster, side, self.commander, rules) || candidates.is_empty() {
            BallotResult { winner: self.commander, tallies, quorum_met: false, decision: Decision::QuorumFailed }
        } else {
            let (winner, decision) = decide(candidates, standing, &tallies, self.commander);
            self.pending = Some(winner);
            BallotResult { winner: Some(winner), tallies, quorum_met: true, decision }
        };
        self.last_result = Some(result.clone());
        self.contest = Contest::Idle;
        Some(result)
    }

    /// Ends a petition without a ballot and starts the call cooldown.
    pub fn fail_petition(&mut self, turn: u32, rules: &ElectionRules) {
        if matches!(self.contest, Contest::Petition { .. }) {
            self.cooldown_until_turn = turn.saturating_add(rules.call_cooldown_turns);
            self.contest = Contest::Idle;
        }
    }

    /// Cancels any running petition or ballot without a result.
    pub fn cancel_contest(&mut self) {
        self.contest = Contest::Idle;
    }

    /// Seats the waiting ballot winner if they still play on the side; returns who was seated.
    pub fn seat_pending(&mut self, roster: &Roster, side: Side, rules: &ElectionRules, turn: u32) -> Option<PlayerId> {
        let pending = self.pending.take()?;
        if !roster.get(pending).is_some_and(|player| player.plays_on(side)) {
            return None;
        }
        self.commander = Some(pending);
        self.seated_turn = Some(turn);
        self.immune_until_turn = turn.saturating_add(rules.immunity_turns);
        Some(pending)
    }

    /// Removes a departed player from the running contest.
    pub fn forget_player(&mut self, player: PlayerId) {
        match &mut self.contest {
            Contest::Idle => {}
            Contest::Petition { standing, .. } => standing.retain(|id| *id != player),
            Contest::Ballot { candidates, ballots, standing, .. } => {
                ballots.remove(&player);
                ballots.retain(|_, choice| *choice != player);
                candidates.retain(|id| *id != player);
                standing.retain(|id| *id != player);
            }
        }
    }

    /// The deadline of the running ballot, if any.
    #[must_use]
    pub fn ballot_deadline(&self) -> Option<Millis> {
        match &self.contest {
            Contest::Ballot { ends_at, .. } => Some(*ends_at),
            _ => None,
        }
    }
}

/// Seconds the turn clock must have left to call a petition: a full ballot plus the margin.
#[must_use]
pub fn call_cutoff_seconds(rules: &ElectionRules) -> u32 {
    rules.ballot_seconds.saturating_add(CALL_MARGIN_SECONDS)
}

/// The connected players of a side who take part in its elections: everyone but the commander.
#[must_use]
pub fn electorate(roster: &Roster, side: Side, commander: Option<PlayerId>) -> Vec<PlayerId> {
    roster.active(side).into_iter().filter(|id| Some(*id) != commander).collect()
}

/// Stand count that opens a ballot: the quorum, but never below the minimum.
#[must_use]
pub fn petition_threshold(roster: &Roster, side: Side, commander: Option<PlayerId>, rules: &ElectionRules) -> usize {
    let minimum = usize::try_from(rules.petition_minimum).unwrap_or(usize::MAX);
    minimum.max(quorum(roster, side, commander, rules))
}

/// The set percentage of a side's connected players, capped at those who can take part.
#[must_use]
pub fn quorum(roster: &Roster, side: Side, commander: Option<PlayerId>, rules: &ElectionRules) -> usize {
    let percent = usize::try_from(rules.quorum_percent).unwrap_or(usize::MAX);
    let share = (roster.active(side).len() * percent).div_ceil(100);
    share.min(electorate(roster, side, commander).len())
}

/// Picks the winner from a non-empty candidate list: plurality, then the incumbent among the tied,
/// then whoever stood first among the tied, then the lowest seat.
fn decide(
    candidates: &[PlayerId],
    standing: &[PlayerId],
    tallies: &BTreeMap<PlayerId, u32>,
    incumbent: Option<PlayerId>,
) -> (PlayerId, Decision) {
    let votes = |id: &PlayerId| tallies.get(id).copied().unwrap_or(0);
    let best = candidates.iter().map(votes).max().unwrap_or(0);
    let tied: Vec<PlayerId> = candidates.iter().copied().filter(|id| votes(id) == best).collect();
    if let [only] = tied.as_slice() {
        return (*only, Decision::Plurality);
    }
    if let Some(incumbent) = incumbent.filter(|id| tied.contains(id)) {
        return (incumbent, Decision::TieIncumbent);
    }
    let earliest = standing.iter().copied().find(|id| tied.contains(id)).or_else(|| tied.iter().copied().min());
    (earliest.unwrap_or(candidates[0]), Decision::TieEarliest)
}
