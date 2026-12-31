//! Host rules: settings, removing and banning seats, side assignment, mods, starting, and the clock.

use gc_content::{NativeRemap, PerSide, Side};
use serde_json::{Map, Value};

use super::{Campaign, Ended, fresh_economies};
use crate::battle::HostStatus;
use crate::board::Board;
use crate::clock::{Clock, PauseCause, Timer};
use crate::cx::Cx;
use crate::event::Event;
use crate::ids::{Millis, PlayerId};
use crate::phase::Phase;
use crate::play::Play;
use crate::reject::Reject;
use crate::roster::{Role, SyncStatus};
use crate::settings::ModEntry;
use crate::snapshot::Snapshot;

impl Campaign {
    /// Applies a settings patch; in the lobby a new galaxy, era, or balance rebuilds the board and shops.
    /// After the lobby only what `only_live_fields_changed` allows stays editable; new prices re-price the shops and
    /// ships, and a new turn timer restarts a turn the host has on hold, such as one loaded from a save.
    pub(super) fn edit_settings(&mut self, patch: &Map<String, Value>, cx: &Cx<'_>) -> Result<(), Reject> {
        let next = self.meta.settings.patched(patch, cx.content).map_err(|err| Reject::BadSettings(err.0))?;
        super::check_hosting(&next, self.meta.hosting, cx.content).map_err(|err| Reject::BadSettings(err.0))?;
        if Side::BOTH.iter().any(|side| self.side_headcount(*side) > super::lobby::side_cap(next.max_players)) {
            return Err(Reject::BadSettings("max players is below a side's player count".to_owned()));
        }
        let setup_changed = next.galaxy_id != self.meta.settings.galaxy_id || next.factions != self.meta.settings.factions;
        let in_lobby = self.turn.phase == Phase::Lobby;
        if !in_lobby && !only_live_fields_changed(&self.meta.settings, &next) {
            return Err(Reject::SetupLocked);
        }
        let rebuild = setup_changed || next.gameplay != self.meta.settings.gameplay;
        let turn_seconds = self.turn_seconds();
        self.meta.settings = next;
        if self.turn_seconds() != turn_seconds {
            self.retime_held_turn(cx.now);
        }
        if rebuild && in_lobby {
            self.refreeze(cx)?;
        } else if rebuild {
            self.snapshot.reprice(&self.meta.settings);
        }
        Ok(())
    }

    /// Gives a planning turn on a host pause the current turn timer in full, still on hold.
    fn retime_held_turn(&mut self, now: Millis) {
        let seconds = self.turn_seconds();
        if let Phase::Planning { clock } = &mut self.turn.phase
            && matches!(clock.timer(), Timer::Paused { cause: PauseCause::Host, .. })
        {
            *clock = Clock::start(now, seconds);
            clock.pause(now, PauseCause::Host);
        }
    }

    /// Re-freezes content from the current settings and resets the board and shops to their start.
    fn refreeze(&mut self, cx: &Cx<'_>) -> Result<(), Reject> {
        self.snapshot = Snapshot::build(&self.meta.settings, cx.content).map_err(|err| Reject::BadSettings(err.0))?;
        self.board = Board::new(&self.snapshot.galaxy);
        self.economy = fresh_economies(&self.snapshot, &self.meta.settings);
        for side in Side::BOTH {
            self.claim_free_unlocks(side);
        }
        Ok(())
    }

    /// Removes a seat (it may rejoin); a removed commander's office is emptied and refilled when possible.
    pub(super) fn kick(&mut self, player: PlayerId, cx: &Cx<'_>) -> Result<(), Reject> {
        self.remove_seat(player).ok_or(Reject::UnknownPlayer)?;
        for side in Side::BOTH {
            self.vacate_absent_commander(side, cx.now);
        }
        Ok(())
    }

    /// Removes a seat and bars its reported Kyber account from this campaign; a seat with no account is only removed.
    pub(super) fn ban(&mut self, player: PlayerId, cx: &mut Cx<'_>) -> Result<(), Reject> {
        let account = self.roster.get(player).and_then(|seat| seat.kyber.as_ref()).map(|kyber| kyber.user_id.clone());
        if let Some(user_id) = account {
            self.bans.insert(&user_id, cx.rng);
        }
        self.kick(player, cx)
    }

    /// Moves a seat to a side as a player, or off both as an observer who cannot pick a side; clears its votes
    /// and office on the side it leaves.
    pub(super) fn assign_side(&mut self, player: PlayerId, side: Option<Side>, cx: &Cx<'_>) -> Result<(), Reject> {
        side.map_or(Ok(()), |side| self.check_human_side(side))?;
        let full = side.is_some_and(|side| !self.has_room_on(side));
        let seat = self.roster.get_mut(player).ok_or(Reject::UnknownPlayer)?;
        if full && !(seat.side == side && seat.role == Role::Player) {
            return Err(Reject::SideFull);
        }
        let previous = seat.side;
        seat.side = side;
        seat.role = if side.is_some() { Role::Player } else { Role::Observer };
        if let Some(left) = previous.filter(|previous| Some(*previous) != side) {
            self.orders[left].forget_voter(player);
            self.economy[left].forget_voter(player);
            self.offices[left].forget_player(player);
        }
        for each in Side::BOTH {
            self.vacate_absent_commander(each, cx.now);
        }
        Ok(())
    }

    /// Replaces the mod list: by the host on a local server, or by the server on a dedicated one.
    pub(super) fn set_mods(&mut self, mods: Vec<ModEntry>, by_host: bool) -> Result<(), Reject> {
        if by_host != self.meta.hosting.mods_editable {
            return Err(Reject::ModsLocked);
        }
        if mods.len() > crate::settings::MAX_MODS {
            return Err(Reject::BadMods("too many mods".to_owned()));
        }
        mods.iter().try_for_each(ModEntry::check).map_err(Reject::BadMods)?;
        if mods.iter().enumerate().any(|(index, entry)| mods[..index].iter().any(|seen| seen.same_mod(entry))) {
            return Err(Reject::BadMods("a mod is listed twice".to_owned()));
        }
        self.meta.settings.mods = mods;
        self.meta.settings.without_unsupported_shop();
        for (_, seat) in self.roster.iter_mut() {
            seat.mod_sync = None;
        }
        Ok(())
    }

    /// Starts the campaign: seats turn-one commanders, re-freezes content, and opens turn 1.
    pub(super) fn start(&mut self, named: &PerSide<Option<PlayerId>>, host: PlayerId, cx: &mut Cx<'_>) -> Result<(), Reject> {
        let manned = |side: &Side| self.roster.has_human_on(*side);
        let ready = match self.play() {
            Play::Singleplayer => Side::BOTH.iter().any(manned),
            Play::Coop => manned(&self.meta.coop_side),
            Play::Pvp => Side::BOTH.iter().all(manned),
        };
        if !ready {
            return Err(Reject::NotEnoughPlayers);
        }
        self.meta.settings.check_expanded_maps().map_err(|err| Reject::BadSettings(err.0))?;
        self.seat_start_commanders(named, host)?;
        self.refreeze(cx)?;
        self.place_native_battles(cx);
        self.turn.number = 1;
        self.emit(Event::CampaignStarted);
        self.begin_planning(cx);
        Ok(())
    }

    /// On native maps (cross-era battles off), moves every battle of the frozen galaxy onto worlds of the matchup's
    /// era, once for the whole campaign.
    fn place_native_battles(&mut self, cx: &mut Cx<'_>) {
        let settings = &self.meta.settings;
        let Some(era) = settings.native_era().filter(|_| !settings.expanded_maps) else { return };
        let (worlds, maps) = (cx.content.native_worlds(), cx.content.maps());
        let remap = NativeRemap::new(era, worlds, maps, self.meta.hosting.play.is_solo(), settings.runs_ioi());
        self.snapshot.galaxy = self.snapshot.galaxy.with_native_battles(&remap, cx.rng);
    }

    /// Fills both offices: a solo player, else the host on their own side, else the named pick, else the
    /// first mod-synced member (when there are mods), else the first member.
    fn seat_start_commanders(&mut self, named: &PerSide<Option<PlayerId>>, host: PlayerId) -> Result<(), Reject> {
        let synced_matters = !self.meta.settings.mods.is_empty();
        for side in Side::BOTH {
            let connected = self.roster.active(side);
            let members = if connected.is_empty() { self.roster.members(side) } else { connected };
            let choice = match members.as_slice() {
                [] if self.ai_sides().contains(&side) => {
                    self.offices[side].vacate();
                    continue;
                }
                [] => return Err(Reject::NotEnoughPlayers),
                [only] => *only,
                _ if members.contains(&host) => host,
                _ => match named[side] {
                    Some(pick) if members.contains(&pick) => pick,
                    Some(_) => return Err(Reject::BadCommanderPick),
                    None => {
                        let synced = members.iter().copied().find(|id| {
                            self.roster.get(*id).and_then(|player| player.mod_sync).is_some_and(|sync| sync.status == SyncStatus::Synced)
                        });
                        synced.filter(|_| synced_matters).unwrap_or(members[0])
                    }
                },
            };
            self.seat_commander(side, choice);
        }
        Ok(())
    }

    /// Pauses the planning countdown.
    pub(super) fn pause_clock(&mut self, now: Millis) {
        if let Phase::Planning { clock } = &mut self.turn.phase {
            clock.pause(now, PauseCause::Host);
        }
    }

    /// Resumes the planning countdown.
    pub(super) fn resume_clock(&mut self, now: Millis) {
        if let Phase::Planning { clock } = &mut self.turn.phase {
            clock.resume(now, PauseCause::Host);
        }
    }

    /// Takes the campaign back to `saved`, an earlier state of itself, saved under `name`. The war goes back; the
    /// people and the host's choices stay as they are now: seats and their sides, bans, the host, the mods, and every
    /// setting a running campaign may change except prices. A battle in the save has to be started again.
    pub fn restore(&mut self, saved: Campaign, name: &str, now: Millis) -> Vec<Event> {
        let mut next = saved;
        let seats: Vec<(PlayerId, Option<Side>)> = next.roster.iter().map(|(player, seat)| (player, seat.side)).collect();
        // Seats that are gone, or have changed side, take their votes, candidacies and office with them.
        for (player, side) in seats {
            match self.roster.get(player) {
                None => {
                    next.remove_seat(player);
                }
                Some(seat) if seat.side != side => {
                    for left in Side::BOTH {
                        next.orders[left].forget_voter(player);
                        next.economy[left].forget_voter(player);
                        next.offices[left].forget_player(player);
                    }
                }
                Some(_) => {}
            }
        }
        for (player, _) in self.roster.iter() {
            if !next.roster.contains(player) {
                next.stats.add_player(player);
            }
        }
        next.roster = self.roster.clone();
        next.bans = self.bans.clone();
        next.meta.host = self.meta.host;
        next.meta.hosting = self.meta.hosting;
        let current = &self.meta.settings;
        let settings = &mut next.meta.settings;
        copy_live_fields(current, settings);
        settings.mods.clone_from(&current.mods);
        settings.without_unsupported_shop();
        next.reload(now);
        for side in Side::BOTH {
            next.vacate_absent_commander(side, now);
        }
        next.sync_wait(now);
        // The clean-up above is part of loading, not news: the server would revoke a seat it reads as having left.
        next.outbox = vec![Event::SaveLoaded { name: name.to_owned() }];
        let events = std::mem::take(&mut next.outbox);
        *self = next;
        events
    }

    /// Ends the campaign because the local host left.
    pub(super) fn end_by_host(&mut self, name: Option<String>) {
        let by = name.filter(|name| !name.is_empty()).or_else(|| self.host_name().map(str::to_owned)).unwrap_or_else(|| "Host".to_owned());
        self.meta.ended = Some(Ended { by });
        self.emit(Event::CampaignEnded);
    }

    /// Readies a campaign the local host loaded from its save: clears an early end, gives the planning turn its full
    /// time on a host pause, and holds a battle until the host starts it again.
    pub(super) fn reload(&mut self, now: Millis) {
        self.meta.ended = None;
        let turn_seconds = self.turn_seconds();
        match &mut self.turn.phase {
            Phase::Planning { clock } => {
                *clock = Clock::start(now, turn_seconds);
                clock.pause(now, PauseCause::Host);
            }
            Phase::Battle { host, .. } => *host = HostStatus::Failed { message: RELOADED_BATTLE.to_owned() },
            Phase::Lobby | Phase::GameOver { .. } => {}
        }
    }
}

/// Why a battle waits after the campaign was loaded from its save.
const RELOADED_BATTLE: &str = "The campaign was loaded from its save. Start the battle again.";

/// Copies onto `to` what a running campaign may change, prices aside, as `from` has it: the name, max players, late-join
/// rule, bot fill and battle size, the bots' reinforcements and aims, the AI's income, the comeback bonus, battle
/// payouts, the turn timer, the respawn wait, and elections.
fn copy_live_fields(from: &crate::settings::Settings, to: &mut crate::settings::Settings) {
    to.name.clone_from(&from.name);
    to.max_players = from.max_players;
    to.battle_size = from.battle_size;
    to.late_join = from.late_join;
    to.bot_fill_teams = from.bot_fill_teams;
    to.bot_fill_capacity = from.bot_fill_capacity;
    to.allow_ai_reinforcements = from.allow_ai_reinforcements;
    to.bot_aim = from.bot_aim;
    to.enemy_bot_aim = from.enemy_bot_aim;
    to.ai_income_percent = from.ai_income_percent;
    to.comeback_after_losses = from.comeback_after_losses;
    to.gameplay.loss_reward = from.gameplay.loss_reward;
    to.gameplay.defend_reward = from.gameplay.defend_reward;
    to.gameplay.conquer_percent = from.gameplay.conquer_percent;
    to.gameplay.turn_seconds = from.gameplay.turn_seconds;
    to.gameplay.respawn_turns = from.gameplay.respawn_turns;
    to.gameplay.elections = from.gameplay.elections;
}

/// True when `next` differs from `current` only in the settings a running campaign may change, prices among them.
fn only_live_fields_changed(current: &crate::settings::Settings, next: &crate::settings::Settings) -> bool {
    let mut kept = next.clone();
    copy_live_fields(current, &mut kept);
    kept.gameplay = kept.gameplay.without_prices();
    let mut base = current.clone();
    base.gameplay = base.gameplay.without_prices();
    kept == base
}