//! The turn and its phase; data that only exists in one phase lives inside that variant.

use gc_content::Side;
use serde::{Deserialize, Serialize};

use crate::battle::{Fight, HostStatus};
use crate::clock::Clock;

/// Which sides still resolve their moves this turn, and in what order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Cursor {
    /// The side that resolves first this turn (`a` on odd turns).
    pub first_mover: Side,
    /// Sides still to resolve, head first.
    pub remaining: Vec<Side>,
    /// Waiting sides whose moving ship died before their step.
    pub destroyed_before_move: Vec<Side>,
}

impl Cursor {
    /// The resolution order for `turn`: `a` first on odd turns, `b` on even ones.
    #[must_use]
    pub fn for_turn(turn: u32) -> Self {
        let first_mover = if turn % 2 == 1 { Side::A } else { Side::B };
        Self { first_mover, remaining: vec![first_mover, first_mover.opponent()], destroyed_before_move: Vec::new() }
    }

    /// The side resolving now.
    #[must_use]
    pub fn head(&self) -> Option<Side> {
        self.remaining.first().copied()
    }

    /// Finishes the head side's step.
    pub fn advance(&mut self) {
        if !self.remaining.is_empty() {
            self.remaining.remove(0);
        }
    }

    /// True when `side` has yet to resolve and is not the one resolving now.
    #[must_use]
    pub fn waiting(&self, side: Side) -> bool {
        self.remaining.iter().skip(1).any(|waiting| *waiting == side)
    }
}

/// Where the campaign is in its turn cycle.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "phase", rename_all = "lowercase")]
pub enum Phase {
    /// Players gather and the host sets up the campaign.
    Lobby,
    /// Sides plan moves, shop, and vote.
    Planning {
        /// The planning countdown.
        clock: Clock,
    },
    /// A Kyber battle decides an arrival; resolution waits for it.
    Battle {
        /// The fight.
        fight: Fight,
        /// The paused resolution.
        cursor: Cursor,
        /// The battle server's status.
        host: HostStatus,
    },
    /// The campaign is won.
    #[serde(rename = "gameover")]
    GameOver {
        /// The winning side.
        winner: Side,
    },
}

impl Phase {
    /// The phase name used in rules and on the wire.
    #[must_use]
    pub fn name(&self) -> PhaseName {
        match self {
            Phase::Lobby => PhaseName::Lobby,
            Phase::Planning { .. } => PhaseName::Planning,
            Phase::Battle { .. } => PhaseName::Battle,
            Phase::GameOver { .. } => PhaseName::GameOver,
        }
    }
}

/// A phase without its data.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PhaseName {
    /// Lobby.
    Lobby,
    /// Planning.
    Planning,
    /// Battle.
    Battle,
    /// Game over.
    #[serde(rename = "gameover")]
    GameOver,
}

/// The turn number, its phase, and the pack sizes frozen when planning opened.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    /// Turn number; 0 in the lobby, 1 once the campaign starts.
    pub number: u32,
    /// Current phase.
    pub phase: Phase,
    /// Effective players per side for this turn's shop pack sizes.
    pub pack_players: u32,
    /// The last turn whose clock ran out with no ship orders on either side.
    #[serde(default)]
    pub last_inaction: Option<u32>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn side_a_moves_first_on_odd_turns() {
        assert_eq!(Cursor::for_turn(1).first_mover, Side::A);
        assert_eq!(Cursor::for_turn(2).first_mover, Side::B);
    }

    #[test]
    fn only_the_non_head_sides_are_waiting() {
        let cursor = Cursor::for_turn(1);
        assert!(!cursor.waiting(Side::A));
        assert!(cursor.waiting(Side::B));
    }
}
