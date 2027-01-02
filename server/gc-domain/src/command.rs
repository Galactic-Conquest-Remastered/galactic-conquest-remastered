//! Everything an actor can ask the campaign to do, and who is asking.

use gc_content::{PerSide, PlanetId, Side, Slug};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::battle::{HostStatus, Report};
use crate::ids::{PlayerId, ShipId};
use crate::health::Health;
use crate::hunt::Hunt;
use crate::roster::ModSync;
use crate::settings::ModEntry;

/// Who issues a command.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Actor {
    /// A seat; host rights come from the campaign's bound host seat.
    Player(PlayerId),
    /// The AI opponent commanding a side with no human players.
    Ai(Side),
    /// The server itself (timers, presence, battle servers).
    System,
}

/// A request to change the campaign. Rejected commands change nothing.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Command {
    /// Takes a seat in the lobby with a display name.
    Join {
        /// Display name (trimmed, 1 to 32 characters).
        name: String,
    },
    /// Picks a side in the lobby.
    SwitchSide {
        /// The side.
        side: Side,
    },
    /// Host: in a co-op lobby, moves the whole team to a side; the AI takes the other.
    SetCoopSide {
        /// The team's side.
        side: Side,
    },
    /// Leaves the campaign for good.
    Leave,
    /// Stores the caller's Battlefront identity.
    SetKyberIdentity {
        /// Kyber user id.
        user_id: String,
        /// Persona name.
        persona: String,
    },
    /// Reports the caller's own mod download progress.
    ReportModSync(ModSync),
    /// Host: changes settings (lobby only for galaxy, factions, and balance).
    EditSettings {
        /// Partial settings.
        patch: Map<String, Value>,
    },
    /// Host: removes a seat (it may rejoin).
    Kick {
        /// The seat.
        player: PlayerId,
    },
    /// Host: removes a seat and bars its Kyber account from this campaign.
    Ban {
        /// The seat.
        player: PlayerId,
    },
    /// Host: moves a seat to a side, or off both.
    AssignSide {
        /// The seat.
        player: PlayerId,
        /// The side, or `None`.
        side: Option<Side>,
    },
    /// Host: replaces the mod list (local hosting, lobby only).
    SetMods {
        /// The new list.
        mods: Vec<ModEntry>,
    },
    /// Host: starts the campaign, optionally naming commanders for crowded sides.
    Start {
        /// Commander picks per side.
        #[serde(default)]
        commanders: PerSide<Option<PlayerId>>,
    },
    /// Host or server: pauses the planning clock.
    PauseClock,
    /// Host or server: resumes the planning clock.
    ResumeClock,
    /// The AI opponent saves what it remembers for its next turn. Never on the wire.
    #[serde(skip)]
    RememberHunt {
        /// The memory.
        hunt: Hunt,
    },
    /// Commander: plans one ship's hyperlane jump.
    SetOrder {
        /// The ship.
        ship: ShipId,
        /// The neighboring planet.
        to: PlanetId,
    },
    /// Commander: cancels a ship's jump.
    ClearOrder {
        /// The ship.
        ship: ShipId,
    },
    /// Commander: builds a ship on an owned, empty, capturable planet.
    BuyShip {
        /// The planet.
        planet: PlanetId,
    },
    /// Commander: buys a shop row or the next upgrade rung.
    BuyItem {
        /// The item.
        item: Slug,
    },
    /// Commander: ends the side's turn with the planned orders.
    ConfirmTurn,
    /// Commander: ends the side's turn without moving.
    SkipTurn,
    /// Commander: takes back End turn while the other side is still planning.
    ReopenTurn,
    /// Teammate: votes for a shop row.
    ShopVote {
        /// The item.
        item: Slug,
    },
    /// Teammate: takes back their shop vote.
    ClearShopVote,
    /// Teammate: votes for one ship's jump.
    FleetVote {
        /// The ship.
        ship: ShipId,
        /// The neighboring planet.
        to: PlanetId,
    },
    /// Teammate: votes to hold, or clears the hold vote; `None` toggles.
    HoldVote {
        /// The wanted state.
        #[serde(default)]
        hold: Option<bool>,
    },
    /// Calls a petition against the commander.
    CallElection,
    /// Stands in the open petition.
    Stand,
    /// Casts a secret ballot.
    CastBallot {
        /// The candidate.
        candidate: PlayerId,
    },
    /// Commander: passes the office to a connected teammate at once, without a vote.
    HandOver {
        /// The new commander.
        successor: PlayerId,
    },
    /// Gives the current battle to the other side (singleplayer, a co-op commander alone in the match, or anyone
    /// in the battle with battle cheats on).
    Surrender,
    /// Debug: gives the current battle to the sender's side; needs battle cheats on.
    WinBattle,
    /// Host or server: reports the winner and stats of the current battle.
    ReportBattle {
        /// The winning side.
        winner: Side,
        /// Stats and consumed stock.
        #[serde(flatten)]
        report: Report,
    },
    /// Host or server: reports the battle server's status.
    SetBattleHost(HostStatus),
    /// Server: runs due timers (turn expiry, ballots, commander grace).
    Tick,
    /// Server: a seat connected or disconnected.
    Presence {
        /// The seat.
        player: PlayerId,
        /// Connected now.
        connected: bool,
    },
    /// Server: a seat's measured connection health.
    Health {
        /// The seat.
        player: PlayerId,
        /// The measurement.
        health: Health,
    },
    /// Server: binds the authenticated host to a seat.
    BindHost {
        /// The seat.
        player: PlayerId,
    },
    /// Server: replaces the mod list from the dedicated server's mod folder.
    SetServerMods {
        /// The new list.
        mods: Vec<ModEntry>,
    },
    /// Server: the local host left, ending the campaign.
    EndByHost {
        /// The host's name.
        name: Option<String>,
    },
    /// Server: the local host loaded the campaign from its save; it waits for the host to continue.
    Reload,
}
