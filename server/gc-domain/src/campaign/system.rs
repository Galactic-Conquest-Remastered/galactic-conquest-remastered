//! Server-driven rules: due timers, presence, and connection health.

use gc_content::Side;

use super::Campaign;
use crate::clock::PauseCause;
use crate::cx::Cx;
use crate::health::Health;
use crate::ids::{Millis, PlayerId};
use crate::phase::Phase;
use crate::reject::Reject;

impl Campaign {
    /// Runs every due timer: lapsed commanders are replaced, an expired turn resolves, due ballots close.
    pub(super) fn tick(&mut self, cx: &mut Cx<'_>) {
        if matches!(self.turn.phase, Phase::Battle { .. }) {
            self.fail_petitions();
        }
        self.replace_lapsed_commanders(cx.now);
        if matches!(&self.turn.phase, Phase::Planning { clock } if clock.expired(cx.now)) {
            if self.no_ship_orders() {
                self.turn.last_inaction = Some(self.turn.number);
            }
            for side in Side::BOTH {
                self.orders[side].set_done(true);
            }
            self.finish_planning(cx);
        }
        self.close_due_ballots(cx.now);
    }

    /// True when no ship on either side has an order.
    fn no_ship_orders(&self) -> bool {
        Side::BOTH.into_iter().all(|side| self.board.fleet(side).ships().iter().all(|ship| ship.order.is_none()))
    }

    /// Records a seat connecting or disconnecting; in a running campaign the lone connected player on that side then
    /// commands it. A returning seat whose side is now full is refused until there is room.
    pub(super) fn presence(&mut self, player: PlayerId, connected: bool, now: Millis) -> Result<(), Reject> {
        let seat = self.roster.get(player).ok_or(Reject::UnknownPlayer)?;
        let returning = connected && seat.claimed && !seat.connected && seat.role == crate::roster::Role::Player;
        if let Some(side) = seat.side.filter(|_| returning)
            && !self.has_room_on(side)
        {
            return Err(Reject::SideFull);
        }
        let seat = self.roster.get_mut(player).ok_or(Reject::UnknownPlayer)?;
        seat.connected = connected;
        if connected {
            seat.claimed = true;
            seat.health.losing_since = None;
        } else if seat.health.losing_since.is_none() && seat.health.status != crate::health::HealthStatus::Disconnected {
            seat.health.losing_since = Some(now);
        }
        if let Some(side) = seat.side
            && matches!(self.turn.phase, Phase::Planning { .. } | Phase::Battle { .. })
        {
            self.ensure_solo(side);
        }
        Ok(())
    }

    /// True when the campaign has no mods or the seat has reported all mods synced.
    #[must_use]
    pub(crate) fn is_seat_synced(&self, player: PlayerId) -> bool {
        if self.meta.settings.mods.is_empty() {
            return true;
        }
        self.roster
            .get(player)
            .and_then(|seat| seat.mod_sync)
            .is_some_and(|sync| sync.status == crate::roster::SyncStatus::Synced)
    }

    /// Sides a co-op or PvP campaign waits for during planning: those humans play with no connected, synced player.
    #[must_use]
    pub fn waiting_for(&self) -> Vec<Side> {
        if self.play().is_solo() || !matches!(self.turn.phase, Phase::Planning { .. }) {
            return Vec::new();
        }
        let ai = self.ai_sides();
        Side::BOTH
            .into_iter()
            .filter(|side| !ai.contains(side))
            .filter(|side| !self.roster.active(*side).into_iter().any(|id| self.is_seat_synced(id)))
            .collect()
    }

    /// Pauses the planning clock while the campaign is short of players, and resumes it once it is not.
    pub(super) fn sync_wait(&mut self, now: Millis) {
        let short = if self.play().is_solo() { !self.roster.anyone_connected() } else { !self.waiting_for().is_empty() };
        if let Phase::Planning { clock } = &mut self.turn.phase {
            if short {
                clock.pause(now, PauseCause::Empty);
            } else {
                clock.resume(now, PauseCause::Empty);
            }
        }
    }

    /// Stores a seat's measured connection health.
    pub(super) fn set_health(&mut self, player: PlayerId, health: Health) -> Result<(), Reject> {
        self.roster.get_mut(player).ok_or(Reject::UnknownPlayer)?.health = health;
        Ok(())
    }
}
