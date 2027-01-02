//! Seat rules: joining, picking a side, leaving, Kyber identity, mod sync, and binding the host.

use gc_content::Side;

use super::Campaign;
use crate::cx::Cx;
use crate::event::Event;
use crate::health::Health;
use crate::ids::PlayerId;
use crate::phase::Phase;
use crate::play::Play;
use crate::reject::Reject;
use crate::roster::{
    KyberIdentity, MAX_KYBER_FIELD_LEN, ModSync, Player, Role, SyncStatus, clean_name,
    has_control_chars,
};
use crate::settings::LateJoin;

impl Campaign {
    /// Takes a seat: on the team's side in co-op, else on the thinner side (ties go to `a`). After a PvP start the
    /// `late_join` setting rules: auto balance fixes that side, and player-chooses leaves the seat without one.
    pub(super) fn join(&mut self, player: PlayerId, raw_name: &str, now: crate::ids::Millis) -> Result<(), Reject> {
        let name = clean_name(raw_name).ok_or(Reject::BadName)?;
        if self.roster.contains(player) {
            return Err(Reject::AlreadyJoined);
        }
        if matches!(self.turn.phase, Phase::GameOver { .. }) {
            return Err(Reject::WrongPhase);
        }
        if self.roster.slot_total() >= usize::try_from(self.meta.settings.max_players).unwrap_or(usize::MAX) {
            return Err(Reject::Full);
        }
        let late = self.turn.phase != Phase::Lobby;
        let side = self
            .coop_side()
            .or_else(|| (!late || self.meta.settings.late_join == LateJoin::AutoBalance).then(|| self.thinner_side()));
        if side.is_some_and(|side| !self.has_room_on(side)) {
            return Err(Reject::Full);
        }
        self.roster.insert(
            player,
            Player {
                name,
                side,
                role: Role::Player,
                connected: true,
                kyber: None,
                mod_sync: None,
                health: Health { losing_since: Some(now), ..Health::default() },
                claimed: false,
            },
        );
        self.stats.add_player(player);
        self.emit(Event::PlayerJoined { player });
        if let (true, Some(side)) = (late, side) {
            self.ensure_solo(side);
        }
        Ok(())
    }

    /// The side with fewer players; ties go to `a`.
    fn thinner_side(&self) -> Side {
        if self.side_headcount(Side::A) <= self.side_headcount(Side::B) { Side::A } else { Side::B }
    }

    /// Players counted on `side`: connected seats plus joins still waiting for their first socket. An offline seat
    /// that connected before only remembers its side, in the lobby and after the start alike.
    pub(super) fn side_headcount(&self, side: Side) -> usize {
        self.roster.slot_count(side)
    }

    /// True while `side` holds fewer than half of max players.
    pub(super) fn has_room_on(&self, side: Side) -> bool {
        self.side_headcount(side) < side_cap(self.meta.settings.max_players)
    }

    /// Moves the caller to `side` in the lobby; after the start only a late joiner without a side may pick, once.
    pub(super) fn switch_side(&mut self, player: PlayerId, side: Side) -> Result<(), Reject> {
        self.check_human_side(side)?;
        let late = self.turn.phase != Phase::Lobby;
        let room = self.has_room_on(side);
        let seat = self.roster.get_mut(player).ok_or(Reject::UnknownPlayer)?;
        if seat.role != Role::Player {
            return Err(Reject::NotOnSide);
        }
        if late && seat.side.is_some() {
            return Err(Reject::WrongPhase);
        }
        if seat.side != Some(side) && !room {
            return Err(Reject::SideFull);
        }
        seat.side = Some(side);
        if late {
            self.ensure_solo(side);
        }
        Ok(())
    }

    /// Refuses a seat on the side a co-op campaign gives the AI.
    pub(super) fn check_human_side(&self, side: Side) -> Result<(), Reject> {
        if self.coop_side().is_some_and(|team| team != side) {
            return Err(Reject::AiSide);
        }
        Ok(())
    }

    /// Moves the whole co-op team, and the AI with it, to the other side of the matchup.
    pub(super) fn set_coop_side(&mut self, side: Side, cx: &Cx<'_>) -> Result<(), Reject> {
        if self.play() != Play::Coop {
            return Err(Reject::NotAllowed);
        }
        self.meta.coop_side = side;
        for (_, seat) in self.roster.iter_mut() {
            seat.side = seat.side.map(|_| side);
        }
        for each in Side::BOTH {
            self.vacate_absent_commander(each, cx.now);
        }
        Ok(())
    }

    /// Leaves: in the lobby (or before the seat ever connected) the seat is removed; after the start it stays offline
    /// to remember its side. A departing commander is succeeded automatically.
    pub(super) fn leave(&mut self, player: PlayerId, cx: &Cx<'_>) -> Result<(), Reject> {
        let seat = self.roster.get(player).ok_or(Reject::UnknownPlayer)?;
        if self.turn.phase != Phase::Lobby && seat.claimed {
            return self.leave_running(player, cx);
        }
        let departed = self.remove_seat(player).ok_or(Reject::UnknownPlayer)?;
        for side in Side::BOTH {
            if departed.side == Some(side) && self.offices[side].is_commander(player) {
                self.replace_commander(side, player, &departed.name, crate::office::SuccessionReason::Left, cx.now);
            } else {
                self.vacate_absent_commander(side, cx.now);
            }
        }
        Ok(())
    }

    /// Leaves a running campaign: the seat goes offline and keeps its side; its votes and candidacy are dropped.
    fn leave_running(&mut self, player: PlayerId, cx: &Cx<'_>) -> Result<(), Reject> {
        let seat = self.roster.get_mut(player).ok_or(Reject::UnknownPlayer)?;
        seat.connected = false;
        let (side, name) = (seat.side, seat.name.clone());
        for each in Side::BOTH {
            self.orders[each].forget_voter(player);
            self.economy[each].forget_voter(player);
            self.offices[each].forget_player(player);
            if side == Some(each) && self.offices[each].is_commander(player) {
                self.replace_commander(each, player, &name, crate::office::SuccessionReason::Left, cx.now);
            }
        }
        Ok(())
    }

    /// Removes a seat and every trace of it in votes, petitions, and ballots; returns the seat.
    pub(super) fn remove_seat(&mut self, player: PlayerId) -> Option<Player> {
        let departed = self.roster.remove(player)?;
        for side in Side::BOTH {
            self.orders[side].forget_voter(player);
            self.economy[side].forget_voter(player);
            self.offices[side].forget_player(player);
        }
        self.stats.remove_player(player);
        self.emit(Event::PlayerLeft { player });
        Some(departed)
    }

    /// Stores the caller's Battlefront identity; a Kyber user id belongs to one seat only, and a banned one loses its seat.
    pub(super) fn set_identity(&mut self, player: PlayerId, raw_user: &str, raw_persona: &str, cx: &Cx<'_>) -> Result<(), Reject> {
        if has_control_chars(raw_user) || has_control_chars(raw_persona) {
            return Err(Reject::BadIdentity);
        }
        let (user_id, persona) = (raw_user.trim(), raw_persona.trim());
        let bounded = |text: &str| (1..=MAX_KYBER_FIELD_LEN).contains(&text.encode_utf16().count());
        if !bounded(user_id) || !bounded(persona) || user_id.chars().any(char::is_whitespace) {
            return Err(Reject::BadIdentity);
        }
        if !self.roster.contains(player) {
            return Err(Reject::UnknownPlayer);
        }
        if self.bans.contains(user_id) {
            return self.kick(player, cx);
        }
        if self.roster.by_kyber_user(user_id).is_some_and(|holder| holder != player) {
            return Err(Reject::IdentityTaken);
        }
        let seat = self.roster.get_mut(player).ok_or(Reject::UnknownPlayer)?;
        seat.kyber = Some(KyberIdentity { user_id: user_id.to_owned(), persona: persona.to_owned() });
        Ok(())
    }

    /// Records the caller's mod sync progress against the campaign mod list.
    pub(super) fn report_mod_sync(&mut self, player: PlayerId, report: ModSync, now: crate::Millis) -> Result<(), Reject> {
        let required = u32::try_from(self.meta.settings.mods.len()).unwrap_or(u32::MAX);
        let consistent = report.synced <= report.total
            && report.total == required
            && (report.status != SyncStatus::Synced || report.synced == report.total);
        if !consistent {
            return Err(Reject::BadModSync);
        }
        let seat = self.roster.get_mut(player).ok_or(Reject::UnknownPlayer)?;
        seat.mod_sync = Some(report);
        self.sync_wait(now);
        Ok(())
    }

    /// Binds the authenticated host to a joined seat.
    pub(super) fn bind_host(&mut self, player: PlayerId) -> Result<(), Reject> {
        if !self.roster.contains(player) {
            return Err(Reject::UnknownPlayer);
        }
        self.meta.host = Some(player);
        Ok(())
    }

    /// The host seat's display name, if it has joined.
    #[must_use]
    pub fn host_name(&self) -> Option<&str> {
        self.meta.host.and_then(|host| self.roster.get(host)).map(|player| player.name.as_str())
    }
}

/// Most players one side may hold: half of max players.
pub(super) fn side_cap(max_players: u32) -> usize {
    usize::try_from(max_players / 2).unwrap_or(usize::MAX)
}
