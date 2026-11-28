//! A side's planning state: whether its turn is ended and its teammates' advisory turn votes.

use std::collections::BTreeMap;

use gc_content::PlanetId;
use serde::{Deserialize, Serialize};

use crate::ids::{PlayerId, ShipId};

/// One teammate's single advisory turn vote.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Vote {
    /// Move this ship one hyperlane to `to`.
    Move {
        /// The ship.
        ship: ShipId,
        /// The neighboring planet.
        to: PlanetId,
    },
    /// Make no move this turn.
    Hold,
}

/// One side's planning state.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Orders {
    done: bool,
    votes: BTreeMap<PlayerId, Vote>,
}

impl Orders {
    /// True when the commander ended the side's turn.
    #[must_use]
    pub fn done(&self) -> bool {
        self.done
    }

    /// Ends or reopens the side's turn.
    pub fn set_done(&mut self, done: bool) {
        self.done = done;
    }

    /// Votes by teammate.
    #[must_use]
    pub fn votes(&self) -> &BTreeMap<PlayerId, Vote> {
        &self.votes
    }

    /// Records a teammate's vote, replacing any earlier one.
    pub fn vote(&mut self, voter: PlayerId, vote: Vote) {
        self.votes.insert(voter, vote);
    }

    /// Removes a teammate's vote.
    pub fn forget_voter(&mut self, voter: PlayerId) {
        self.votes.remove(&voter);
    }

    /// True when the teammate votes to hold.
    #[must_use]
    pub fn holds(&self, voter: PlayerId) -> bool {
        matches!(self.votes.get(&voter), Some(Vote::Hold))
    }

    /// Opens a fresh planning window.
    pub fn reset(&mut self) {
        self.done = false;
        self.votes.clear();
    }
}
