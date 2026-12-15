//! The campaign: every part of the game state, and the one entry point that applies commands to it.

mod admin;
mod comeback;
mod engine;
mod fight;
mod lobby;
mod planning;
mod politics;
mod system;

use gc_content::{Bonus, PerSide, Side};
use serde::{Deserialize, Serialize};

use crate::bans::Bans;
use crate::board::Board;
use crate::comeback::Streak;
use crate::command::{Actor, Command};
use crate::cx::Cx;
use crate::economy::{Economy, Market};
use crate::event::Event;
use crate::ids::{Credits, Millis, PlayerId};
use crate::office::Office;
use crate::orders::Orders;
use crate::phase::{Phase, Turn};
use crate::policy::{is_planning_move, permit};
use crate::reject::Reject;
use crate::roster::{Role, Roster};
use crate::settings::{Settings, SettingsError};
use crate::snapshot::Snapshot;
use crate::stats::Stats;

/// How the server hosts this campaign; fixed when the campaign is created.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hosting {
    /// True on a host's own machine: the host may edit the mod list.
    pub mods_editable: bool,
    /// True when an AI opponent plays any side without humans.
    pub singleplayer: bool,
}

/// Why a campaign ended early.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ended {
    /// The name of the host who left.
    pub by: String,
}

/// Campaign-wide facts: settings, the host seat, and early end.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    /// Host settings.
    pub settings: Settings,
    /// How it is hosted.
    pub hosting: Hosting,
    /// The authenticated host seat.
    pub host: Option<PlayerId>,
    /// Set when the local host left.
    pub ended: Option<Ended>,
}

/// Full turns the cruel AI must wait after buying a ship before it may buy another (bought on 5, next on 8).
const CRUEL_SHIP_COOLDOWN_TURNS: u32 = 2;
/// Percent of each battle credit an AI side earns, at every difficulty (user, 2026-12-13: 2x).
pub const AI_CREDIT_PERCENT: u64 = 200;
/// Percent of each battle credit the cruel AI earns instead, at every difficulty (user, 2026-12-13: 3.5x).
pub const CRUEL_AI_CREDIT_PERCENT: u64 = 350;

/// The whole campaign. Change it only through [`Campaign::handle`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Campaign {
    meta: Meta,
    snapshot: Snapshot,
    roster: Roster,
    board: Board,
    economy: PerSide<Economy>,
    orders: PerSide<Orders>,
    offices: PerSide<Office>,
    stats: Stats,
    turn: Turn,
    /// Banned Kyber accounts for this campaign only, as salted digests.
    #[serde(default)]
    bans: Bans,
    /// Each side's battle losses in a row and comeback bonus; older saves lack it.
    #[serde(default)]
    streaks: PerSide<Streak>,
    #[serde(skip)]
    outbox: Vec<Event>,
}

impl Campaign {
    /// Creates a campaign in its lobby from validated settings.
    ///
    /// # Errors
    /// Returns [`SettingsError`] when the settings' galaxy or factions are not loaded.
    pub fn new(
        settings: Settings,
        hosting: Hosting,
        cx: &Cx<'_>,
    ) -> Result<Campaign, SettingsError> {
        check_hosting(&settings, hosting, cx.content)?;
        let snapshot = Snapshot::build(&settings, cx.content)?;
        let board = Board::new(&snapshot.galaxy);
        let economy = fresh_economies(&snapshot, &settings);
        let mut campaign = Campaign {
            meta: Meta {
                settings,
                hosting,
                host: None,
                ended: None,
            },
            snapshot,
            roster: Roster::default(),
            board,
            economy,
            orders: PerSide::default(),
            offices: PerSide::default(),
            stats: Stats::default(),
            turn: Turn {
                number: 0,
                phase: Phase::Lobby,
                pack_players: 1,
                last_inaction: None,
            },
            bans: Bans::default(),
            streaks: PerSide::default(),
            outbox: Vec::new(),
        };
        for side in Side::BOTH {
            campaign.claim_free_unlocks(side);
        }
        Ok(campaign)
    }

    /// Applies one command atomically: on success the campaign changes and the events are returned;
    /// on rejection nothing changes.
    ///
    /// # Errors
    /// Returns the [`Reject`] reason when the command breaks a rule.
    pub fn handle(
        &mut self,
        actor: Actor,
        command: Command,
        cx: &mut Cx<'_>,
    ) -> Result<Vec<Event>, Reject> {
        if self.meta.ended.is_some() && actor != Actor::System {
            return Err(Reject::Ended);
        }
        permit(actor, self.meta.host, self.turn.phase.name(), &command)?;
        if is_planning_move(&command) && !self.waiting_for().is_empty() {
            return Err(Reject::WaitingForPlayers);
        }
        let mut next = self.clone();
        next.apply(actor, command, cx)?;
        next.sync_wait(cx.now);
        let events = std::mem::take(&mut next.outbox);
        *self = next;
        Ok(events)
    }

    /// Routes a permitted command to its rule.
    fn apply(&mut self, actor: Actor, command: Command, cx: &mut Cx<'_>) -> Result<(), Reject> {
        match command {
            Command::Join { name } => self.join(seat(actor)?, &name, cx.now),
            Command::SwitchSide { side } => self.switch_side(seat(actor)?, side),
            Command::Leave => self.leave(seat(actor)?, cx),
            Command::SetKyberIdentity { user_id, persona } => {
                self.set_identity(seat(actor)?, &user_id, &persona, cx)
            }
            Command::ReportModSync(report) => self.report_mod_sync(seat(actor)?, report, cx.now),
            Command::EditSettings { patch } => self.edit_settings(&patch, cx),
            Command::Kick { player } => self.kick(player, cx),
            Command::Ban { player } => self.ban(player, cx),
            Command::AssignSide { player, side } => self.assign_side(player, side, cx),
            Command::SetMods { mods } => self.set_mods(mods, true),
            Command::SetServerMods { mods } => self.set_mods(mods, false),
            Command::Start { commanders } => self.start(&commanders, seat(actor)?, cx),
            Command::PauseClock => infallible(|| self.pause_clock(cx.now)),
            Command::ResumeClock => infallible(|| self.resume_clock(cx.now)),
            Command::SetOrder { ship, to } => self.set_order(actor, ship, to),
            Command::ClearOrder { ship } => self.clear_order(actor, ship),
            Command::BuyShip { planet } => self.buy_ship(actor, planet),
            Command::BuyItem { item } => self.shop_open().and_then(|()| self.buy_item(actor, item.as_str())),
            Command::ConfirmTurn => self.end_side_turn(actor, false, cx),
            Command::SkipTurn => self.end_side_turn(actor, true, cx),
            Command::ReopenTurn => self.reopen_turn(actor),
            Command::ShopVote { item } => self.shop_open().and_then(|()| self.shop_vote(seat(actor)?, item)),
            Command::ClearShopVote => self.shop_open().and_then(|()| self.clear_shop_vote(seat(actor)?)),
            Command::FleetVote { ship, to } => self.fleet_vote(seat(actor)?, ship, to),
            Command::HoldVote { hold } => self.hold_vote(seat(actor)?, hold),
            Command::CallElection => self.call_election(seat(actor)?, cx.now),
            Command::Stand => self.stand(seat(actor)?, cx.now),
            Command::CastBallot { candidate } => self.cast_ballot(seat(actor)?, candidate, cx.now),
            Command::Surrender => self.surrender(seat(actor)?, cx),
            Command::ReportBattle { winner, report } => self.report_battle(winner, &report, cx),
            Command::SetBattleHost(status) => self.set_battle_host(status),
            Command::Tick => infallible(|| self.tick(cx)),
            Command::Presence { player, connected } => self.presence(player, connected, cx.now),
            Command::Health { player, health } => self.set_health(player, health),
            Command::BindHost { player } => self.bind_host(player),
            Command::EndByHost { name } => infallible(|| self.end_by_host(name)),
            Command::Reload => infallible(|| self.reload(cx.now)),
        }
    }

    /// Host settings and hosting facts.
    #[must_use]
    pub fn meta(&self) -> &Meta {
        &self.meta
    }

    /// The content frozen at setup.
    #[must_use]
    pub fn snapshot(&self) -> &Snapshot {
        &self.snapshot
    }

    /// Every seat.
    #[must_use]
    pub fn roster(&self) -> &Roster {
        &self.roster
    }

    /// Planet owners and fleets.
    #[must_use]
    pub fn board(&self) -> &Board {
        &self.board
    }

    /// One side's treasury and shop.
    #[must_use]
    pub fn economy(&self, side: Side) -> &Economy {
        &self.economy[side]
    }

    /// One side's planning state.
    #[must_use]
    pub fn orders(&self, side: Side) -> &Orders {
        &self.orders[side]
    }

    /// One side's commander office.
    #[must_use]
    pub fn office(&self, side: Side) -> &Office {
        &self.offices[side]
    }

    /// Player totals and battle history.
    #[must_use]
    pub fn stats(&self) -> &Stats {
        &self.stats
    }

    /// The turn and phase.
    #[must_use]
    pub fn turn(&self) -> &Turn {
        &self.turn
    }

    /// Pricing for one side under the current ownership.
    #[must_use]
    pub fn market(&self, side: Side) -> Market<'_> {
        market_of(&self.snapshot, &self.board, &self.meta, &self.turn, side, self.ai_sides().contains(&side))
    }

    /// Bonus rows on every world `side` owns, counting `captured` as owned too.
    pub(crate) fn owned_bonuses(&self, side: Side, captured: Option<&str>) -> Vec<Bonus> {
        self.snapshot
            .galaxy
            .planets()
            .iter()
            .filter(|planet| {
                captured == Some(planet.id().as_str())
                    || self.board.owner(planet.id().as_str()) == Some(side)
            })
            .flat_map(|planet| planet.bonuses().iter().cloned())
            .collect()
    }

    /// Sides the AI opponent plays: in singleplayer, every side with no human players.
    #[must_use]
    pub fn ai_sides(&self) -> Vec<Side> {
        if !self.meta.hosting.singleplayer {
            return Vec::new();
        }
        Side::BOTH
            .into_iter()
            .filter(|side| !self.roster.has_human_on(*side))
            .collect()
    }

    /// Seconds each planning window lasts; 0 means no limit, and singleplayer never has one since nobody waits on the player.
    #[must_use]
    pub fn turn_seconds(&self) -> u32 {
        if self.meta.hosting.singleplayer { 0 } else { self.meta.settings.gameplay.turn_seconds }
    }

    /// The treasury `side` started the campaign with.
    #[must_use]
    pub fn starting_credits(&self, side: Side) -> u64 {
        starting_credits(&self.snapshot, &self.meta.settings, side)
    }

    /// Percent of each battle credit `side` earns: [`CRUEL_AI_CREDIT_PERCENT`] for the cruel AI,
    /// [`AI_CREDIT_PERCENT`] for any other AI side, else 100. The starting treasury is never multiplied.
    #[must_use]
    pub fn credit_percent(&self, side: Side) -> u64 {
        if !self.ai_sides().contains(&side) {
            100
        } else if self.meta.settings.cruel_ai {
            CRUEL_AI_CREDIT_PERCENT
        } else {
            AI_CREDIT_PERCENT
        }
    }

    /// The first turn `side` may buy a ship again while the cruel AI's ship cooldown runs; `None` when it may buy now.
    /// Only the cruel AI has a cooldown, and only purchases start it, never respawns.
    #[must_use]
    pub fn next_ship_turn(&self, side: Side) -> Option<u32> {
        let bought = self
            .board
            .fleet(side)
            .last_purchase_turn()
            .filter(|_| self.is_cruel_ai(side))?;
        let next = bought + CRUEL_SHIP_COOLDOWN_TURNS + 1;
        (self.turn.number < next).then_some(next)
    }

    /// True when `side` is played by the AI under the cruel AI setting.
    fn is_cruel_ai(&self, side: Side) -> bool {
        self.meta.settings.cruel_ai && self.ai_sides().contains(&side)
    }

    /// The winner, once the campaign is won.
    #[must_use]
    pub fn winner(&self) -> Option<Side> {
        match self.turn.phase {
            Phase::GameOver { winner } => Some(winner),
            _ => None,
        }
    }

    /// The next time a timer needs [`Command::Tick`]: the planning deadline, a ballot close, or a commander's grace end.
    #[must_use]
    pub fn next_deadline(&self) -> Option<Millis> {
        let clock = match &self.turn.phase {
            Phase::Planning { clock } => clock.deadline(),
            _ => None,
        };
        let ballots = Side::BOTH
            .into_iter()
            .filter_map(|side| self.offices[side].ballot_deadline());
        let grace = Side::BOTH
            .into_iter()
            .filter_map(|side| self.commander_grace_end(side));
        clock.into_iter().chain(ballots).chain(grace).min()
    }

    /// The side a seat plays on, if it is a connected player.
    fn active_side(&self, player: PlayerId) -> Result<Side, Reject> {
        let seat = self.roster.get(player).ok_or(Reject::UnknownPlayer)?;
        match (seat.role, seat.side, seat.connected) {
            (Role::Player, Some(side), true) => Ok(side),
            _ => Err(Reject::NotOnSide),
        }
    }

    /// The side the actor commands: a seated human commander, or the AI on a side without humans.
    fn commanded_side(&self, actor: Actor) -> Result<Side, Reject> {
        match actor {
            Actor::Player(player) => {
                let seat = self.roster.get(player).ok_or(Reject::UnknownPlayer)?;
                let side = seat
                    .side
                    .filter(|_| seat.role == Role::Player)
                    .ok_or(Reject::NotOnSide)?;
                if self.offices[side].is_commander(player) {
                    Ok(side)
                } else {
                    Err(Reject::NotCommander)
                }
            }
            Actor::Ai(side) if self.ai_sides().contains(&side) => Ok(side),
            Actor::Ai(_) | Actor::System => Err(Reject::NotAllowed),
        }
    }

    /// Queues an event for the current command.
    fn emit(&mut self, event: Event) {
        self.outbox.push(event);
    }
}

/// Runs a rule that cannot refuse, as one arm of [`Campaign::apply`].
#[expect(
    clippy::unnecessary_wraps,
    reason = "an arm of the command match, which returns a Result"
)]
fn infallible(rule: impl FnOnce()) -> Result<(), Reject> {
    rule();
    Ok(())
}

/// The seat behind a player actor.
fn seat(actor: Actor) -> Result<PlayerId, Reject> {
    match actor {
        Actor::Player(player) => Ok(player),
        Actor::Ai(_) | Actor::System => Err(Reject::NotAllowed),
    }
}

/// Pricing for one side, built from the parts it reads so a caller may still change the economies.
fn market_of<'a>(
    snapshot: &'a Snapshot,
    board: &'a Board,
    meta: &'a Meta,
    turn: &Turn,
    side: Side,
    bots_only: bool,
) -> Market<'a> {
    Market {
        catalog: &snapshot.catalogs[side],
        galaxy: &snapshot.galaxy,
        board,
        side,
        faction: snapshot.factions[side].id.as_str(),
        balance: &meta.settings.gameplay,
        pack_players: turn.pack_players,
        bots_only,
    }
}

/// Starting economies for both sides from the snapshot and balance.
fn fresh_economies(snapshot: &Snapshot, settings: &Settings) -> PerSide<Economy> {
    let balance = &settings.gameplay;
    PerSide::from_fn(|side| {
        let credits = Credits::new(starting_credits(snapshot, settings, side));
        Economy::new(
            &snapshot.catalogs[side],
            balance.loadout_of(side),
            balance,
            credits,
        )
    })
}

/// The treasury `side` starts with under the balance; the cruel AI starts with the same.
fn starting_credits(snapshot: &Snapshot, settings: &Settings, side: Side) -> u64 {
    let own = snapshot.factions[side].id.as_str();
    let enemy = snapshot.factions[side.opponent()].id.as_str();
    settings
        .gameplay
        .prices_for(own, Some(enemy))
        .starting_credits()
}

/// Refuses settings the hosting cannot use: the cruel AI exists only in singleplayer, and a multiplayer galaxy needs
/// a non-CO-OP battle (or fallback) everywhere its EraLock runs.
///
/// # Errors
/// Returns [`SettingsError`] for the cruel AI in multiplayer, or a galaxy the campaign cannot play.
fn check_hosting(
    settings: &Settings,
    hosting: Hosting,
    content: &gc_content::Content,
) -> Result<(), SettingsError> {
    if settings.cruel_ai && !hosting.singleplayer {
        return Err(SettingsError("Cruel AI is singleplayer only".to_owned()));
    }
    settings.check_coverage(content, hosting.singleplayer)
}

#[cfg(test)]
mod tests;
