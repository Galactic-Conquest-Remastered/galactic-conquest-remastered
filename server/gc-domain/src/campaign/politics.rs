//! Commander rules: seating, solo sides, succession after a departure, petitions, and ballots.

use gc_content::Side;

use super::Campaign;
use crate::event::Event;
use crate::health::HealthStatus;
use crate::ids::{Millis, PlayerId};
use crate::office::{CallBlock, Succession, SuccessionReason, call_cutoff_seconds};
use crate::phase::Phase;
use crate::reject::Reject;
use crate::roster::Role;

impl Campaign {
    /// Seats `player` (never before turn 1) and drops their advisory shop vote.
    pub(super) fn seat_commander(&mut self, side: Side, player: PlayerId) {
        if self.offices[side].seat(player, self.turn.number) {
            self.economy[side].forget_voter(player);
            self.emit(Event::CommanderSeated { side, player });
        }
    }

    /// A side with exactly one connected player has that player as commander, unless a teammate who is offline
    /// but still inside the disconnect grace holds the office.
    pub(super) fn ensure_solo(&mut self, side: Side) {
        let [only] = self.roster.active(side)[..] else { return };
        let held = self.offices[side]
            .commander()
            .is_some_and(|holder| {
                holder != only
                    && self.roster.get(holder).is_some_and(|player| player.plays_on(side) && (player.connected || player.health.losing_since.is_some()))
            });
        if !held {
            self.seat_commander(side, only);
        }
    }

    /// Hands the office of a commander who left the side, or who is disconnected past grace, to a successor.
    pub(super) fn vacate_absent_commander(&mut self, side: Side, now: Millis) {
        let Some(commander) = self.offices[side].commander() else {
            self.ensure_solo(side);
            return;
        };
        let seat = self.roster.get(commander);
        let sole = self.roster.members(side) == [commander];
        let gone = !seat.is_some_and(|player| player.plays_on(side));
        let dropped = !gone && seat.is_some_and(|player| !player.connected && player.health.status == HealthStatus::Disconnected);
        if (gone || dropped) && !sole {
            let name = seat.map_or_else(|| commander.to_string(), |player| player.name.clone());
            let reason = if gone { SuccessionReason::Left } else { SuccessionReason::Disconnected };
            if self.replace_commander(side, commander, &name, reason, now) {
                return;
            }
            if gone {
                self.offices[side].vacate();
            }
        }
        self.ensure_solo(side);
    }

    /// Replaces `departed` with the best-ranked connected teammate; returns true when someone took over.
    ///
    /// In the lobby or after the campaign is won the office is simply emptied. With nobody to take
    /// over, the office is emptied and refilled only if the side has a single player.
    pub(super) fn replace_commander(&mut self, side: Side, departed: PlayerId, name: &str, reason: SuccessionReason, now: Millis) -> bool {
        if !self.offices[side].is_commander(departed) {
            return false;
        }
        self.offices[side].cancel_contest();
        if matches!(self.turn.phase, Phase::Lobby | Phase::GameOver { .. }) {
            self.offices[side].vacate();
            return false;
        }
        let Some(successor) = self.best_successor(side, departed) else {
            self.offices[side].vacate();
            self.ensure_solo(side);
            return false;
        };
        self.offices[side].vacate();
        self.seat_commander(side, successor);
        let successor_name = self.roster.get(successor).map_or_else(|| successor.to_string(), |player| player.name.clone());
        self.offices[side].record_succession(Succession {
            previous: departed,
            previous_name: name.to_owned(),
            successor,
            successor_name,
            reason,
            turn: self.turn.number,
            at: now,
        });
        self.emit(Event::CommanderReplaced { side, previous: departed, successor, reason });
        true
    }

    /// The best-ranked connected, not-disconnected player on `side` other than `excluded`.
    fn best_successor(&self, side: Side, excluded: PlayerId) -> Option<PlayerId> {
        let standings = self.stats.standings(&self.roster);
        self.roster
            .iter()
            .filter(|(id, player)| {
                *id != excluded
                    && player.side == Some(side)
                    && player.role != Role::Observer
                    && player.connected
                    && player.health.status != HealthStatus::Disconnected
            })
            .min_by(|(a_id, a), (b_id, b)| {
                let rank = |id: &PlayerId| standings.get(id).map_or(u32::MAX, |standing| standing.rank);
                rank(a_id).cmp(&rank(b_id)).then_with(|| a.name.cmp(&b.name)).then(a_id.cmp(b_id))
            })
            .map(|(id, _)| id)
    }

    /// When the commander's disconnect grace ends, if a teammate could take over by then.
    pub(super) fn commander_grace_end(&self, side: Side) -> Option<Millis> {
        if matches!(self.turn.phase, Phase::Lobby | Phase::GameOver { .. }) {
            return None;
        }
        let commander = self.offices[side].commander()?;
        let since = self.roster.get(commander)?.health.losing_since?;
        let grace = self.meta.settings.gameplay.elections.commander_disconnect_grace_seconds;
        let teammate = self.roster.iter().any(|(id, player)| {
            id != commander && player.active_on(side) && player.health.status != HealthStatus::Disconnected
        });
        teammate.then(|| since.plus_seconds(grace))
    }

    /// Replaces commanders whose disconnect grace has run out.
    pub(super) fn replace_lapsed_commanders(&mut self, now: Millis) {
        for side in Side::BOTH {
            let Some(due) = self.commander_grace_end(side) else { continue };
            if now < due {
                continue;
            }
            if let Some(commander) = self.offices[side].commander() {
                let name = self.roster.get(commander).map_or_else(|| commander.to_string(), |player| player.name.clone());
                self.replace_commander(side, commander, &name, SuccessionReason::Disconnected, now);
            }
        }
    }

    /// Opens a petition against the caller's commander, unless the turn ends before a full ballot plus the margin.
    pub(super) fn call_election(&mut self, player: PlayerId, now: Millis) -> Result<(), Reject> {
        let side = self.active_side(player)?;
        if self.offices[side].is_commander(player) {
            return Err(Reject::CommanderCannot);
        }
        let rules = &self.meta.settings.gameplay.elections;
        if let Some(block) = self.offices[side].call_block(&self.roster, side, rules, self.turn.number) {
            return Err(Reject::ElectionBlocked(block));
        }
        if self.turn_ms_left(now).is_some_and(|left| left < u64::from(call_cutoff_seconds(rules)) * 1000) {
            return Err(Reject::ElectionBlocked(CallBlock::TooLate));
        }
        self.offices[side].call(player, self.turn.number);
        Ok(())
    }

    /// Milliseconds left on the planning clock; `None` outside planning or without a time limit.
    fn turn_ms_left(&self, now: Millis) -> Option<u64> {
        match &self.turn.phase {
            Phase::Planning { clock } => clock.remaining_ms(now),
            _ => None,
        }
    }

    /// Stands in the caller's side petition; enough standers open the ballot.
    pub(super) fn stand(&mut self, player: PlayerId, now: Millis) -> Result<(), Reject> {
        let side = self.active_side(player)?;
        let rules = self.meta.settings.gameplay.elections;
        self.offices[side].stand(player, &self.roster, side, &rules, now)
    }

    /// Casts the caller's secret ballot.
    pub(super) fn cast_ballot(&mut self, player: PlayerId, candidate: PlayerId, now: Millis) -> Result<(), Reject> {
        let side = self.active_side(player)?;
        self.offices[side].cast(player, candidate, now)
    }

    /// Closes every ballot whose time is up.
    pub(super) fn close_due_ballots(&mut self, now: Millis) {
        let rules = self.meta.settings.gameplay.elections;
        for side in Side::BOTH {
            if let Some(result) = self.offices[side].close_due_ballot(&self.roster, side, &rules, now) {
                self.emit(Event::BallotClosed { side, result });
            }
        }
    }

    /// Ends every open petition (a battle was declared).
    pub(super) fn fail_petitions(&mut self) {
        let rules = self.meta.settings.gameplay.elections;
        for side in Side::BOTH {
            self.offices[side].fail_petition(self.turn.number, &rules);
        }
    }

    /// Planning opens: seat ballot winners, refill empty offices, and close due ballots.
    pub(super) fn open_offices(&mut self, now: Millis) {
        let rules = self.meta.settings.gameplay.elections;
        for side in Side::BOTH {
            if let Some(player) = self.offices[side].seat_pending(&self.roster, side, &rules, self.turn.number) {
                self.economy[side].forget_voter(player);
                self.emit(Event::CommanderSeated { side, player });
            }
            self.vacate_absent_commander(side, now);
            if let Some(result) = self.offices[side].close_due_ballot(&self.roster, side, &rules, now) {
                self.emit(Event::BallotClosed { side, result });
            }
        }
    }
}
