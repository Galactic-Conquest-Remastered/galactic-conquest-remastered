//! What changed, in order; clients animate and notify from these while the state stays the truth.

use gc_content::{PlanetId, Side, Slug};
use serde::Serialize;

use crate::battle::Fight;
use crate::economy::Purchase;
use crate::ids::{Credits, PlayerId, ShipId};
use crate::office::{BallotResult, SuccessionReason};

/// Why a side's treasury grew.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IncomeSource {
    /// Took a neutral world.
    Conquered,
    /// Took an enemy world.
    Captured,
    /// Lost a battle, attacking or defending (the loss reward).
    AttackLost,
    /// Held its own world against an attack.
    Defended,
    /// Trade hubs on owned worlds, paid at the end of the turn.
    Trade,
}

/// Which stock of a side a battle loss came out of.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum StockOwner {
    /// The team stock its players spawn from.
    Players,
    /// The bot quota.
    Bots,
}

/// One change worth showing.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Event {
    /// A seat joined.
    PlayerJoined {
        /// The seat.
        player: PlayerId,
    },
    /// A seat left or was removed.
    PlayerLeft {
        /// The seat.
        player: PlayerId,
    },
    /// The host started the campaign.
    CampaignStarted,
    /// A planning window opened.
    TurnStarted {
        /// The turn.
        turn: u32,
    },
    /// A ship jumped one hyperlane.
    ShipMoved {
        /// Its side.
        side: Side,
        /// The ship.
        ship: ShipId,
        /// Origin.
        from: PlanetId,
        /// Destination.
        to: PlanetId,
    },
    /// A ship was built.
    ShipBuilt {
        /// Its side.
        side: Side,
        /// The ship.
        ship: ShipId,
        /// Where.
        planet: PlanetId,
        /// What the treasury paid.
        price: Credits,
    },
    /// A ship was destroyed.
    ShipDestroyed {
        /// Its side.
        side: Side,
        /// The ship.
        ship: ShipId,
        /// Where it died.
        planet: PlanetId,
    },
    /// A side's last ship came back.
    ShipRespawned {
        /// Its side.
        side: Side,
        /// The ship.
        ship: ShipId,
        /// Where; `None` when no world was free.
        planet: Option<PlanetId>,
        /// True when the side's new comeback bonus is shown on this ship.
        comeback: bool,
    },
    /// A side's lost last ship is still waiting to respawn; sent as each such turn opens.
    ShipRespawning {
        /// Its side.
        side: Side,
        /// The id it will have.
        ship: ShipId,
        /// Where it waits; `None` when no world was free.
        planet: Option<PlanetId>,
        /// Turns until it is a ship again; 0 when its wait is over and no world is free.
        turns: u32,
    },
    /// A side lost enough battles in a row to get the comeback bonus until it next wins.
    ComebackGained {
        /// The side.
        side: Side,
        /// The ship the map shows it on; `None` when the side has none and shows it on its respawn.
        ship: Option<ShipId>,
    },
    /// A planet changed hands.
    PlanetCaptured {
        /// The planet.
        planet: PlanetId,
        /// Previous owner.
        from: Option<Side>,
        /// New owner.
        to: Side,
    },
    /// A commander bought from the shop.
    ItemBought {
        /// The buying side.
        side: Side,
        /// What and for how much.
        purchase: Purchase,
    },
    /// A side's treasury earned credits.
    CreditsEarned {
        /// The earning side.
        side: Side,
        /// How much, after any credit factor.
        amount: Credits,
        /// Why.
        source: IncomeSource,
        /// The world it came from; `None` for trade.
        planet: Option<PlanetId>,
    },
    /// A battle took spawns of one unit out of a side's stock.
    StockLost {
        /// The losing side.
        side: Side,
        /// Whose stock paid for them.
        owner: StockOwner,
        /// The unit.
        item: Slug,
        /// Its name.
        name: String,
        /// Spawns taken.
        count: u32,
    },
    /// An arrival started a battle.
    BattleDeclared {
        /// The fight.
        fight: Fight,
    },
    /// A battle ended.
    BattleEnded {
        /// The fight.
        fight: Fight,
        /// The winner.
        winner: Side,
    },
    /// A ballot closed.
    BallotClosed {
        /// The side.
        side: Side,
        /// The result.
        result: BallotResult,
    },
    /// A new commander took office.
    CommanderSeated {
        /// The side.
        side: Side,
        /// The new commander.
        player: PlayerId,
    },
    /// The office changed hands without a ballot.
    CommanderReplaced {
        /// The side.
        side: Side,
        /// The departed commander.
        previous: PlayerId,
        /// The successor.
        successor: PlayerId,
        /// Why.
        reason: SuccessionReason,
    },
    /// A side won the campaign.
    CampaignWon {
        /// The winner.
        winner: Side,
    },
    /// The local host left and the campaign ended.
    CampaignEnded,
    /// The host loaded a save: the campaign went back to it, so nothing that happened since still holds.
    SaveLoaded {
        /// The save's name.
        name: String,
    },
}

impl Event {
    /// True when a viewer on `side` (or a spectator when `None`) may receive the event.
    ///
    /// Purchases, income, stock losses, and ballot results stay with the side they happened to; a bought ship is revealed
    /// to the other side by the board once resolution reaches it.
    #[must_use]
    pub fn visible_to(&self, side: Option<Side>) -> bool {
        match self {
            Event::ShipBuilt { side: owner, .. }
            | Event::ItemBought { side: owner, .. }
            | Event::CreditsEarned { side: owner, .. }
            | Event::StockLost { side: owner, .. }
            | Event::BallotClosed { side: owner, .. } => side == Some(*owner),
            _ => true,
        }
    }
}
