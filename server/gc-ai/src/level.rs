//! Difficulty profiles: how carefully each shared difficulty level plans its turn.

use gc_domain::BotDifficulty;

/// Score jitter for padawan, in planet-worth units: often enough to pick a lesser move, rarely a pointless one.
const PADAWAN_NOISE: f64 = 0.9;
/// Score jitter for knight: breaks near-ties so its play is not fully predictable.
const KNIGHT_NOISE: f64 = 0.1;
/// Turns master plays out when it re-ranks its best moves; each extra turn multiplies the search by about 16.
const MASTER_TURNS: u32 = 2;

/// What the planner notices on the board.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Awareness {
    /// Sees targets only; ignores which enemy ships threaten its worlds.
    Myopic,
    /// Also weighs enemy ships that threaten its valuable worlds, and keeps fights for when one is near.
    Threats,
}

/// How the planner treats its treasury.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Thrift {
    /// Spends what it has on the shop first, building ships with what is left.
    Spender,
    /// Builds ships first, keeps a reserve toward the next one, and shops only when a battle is near.
    Saver,
}

/// How far ahead the planner looks before it commits to a move.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Lookahead {
    /// Takes the best-scoring move as it stands.
    None,
    /// Plays out this many turns against the opponent's likely replies and takes the best result.
    Turns(u32),
}

/// One difficulty level's planning knobs.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Profile {
    noise: f64,
    awareness: Awareness,
    thrift: Thrift,
    lookahead: Lookahead,
}

impl Profile {
    /// The knobs of a shared difficulty level.
    #[must_use]
    pub(crate) fn new(level: BotDifficulty) -> Self {
        match level {
            BotDifficulty::Padawan => Profile { noise: PADAWAN_NOISE, awareness: Awareness::Myopic, thrift: Thrift::Spender, lookahead: Lookahead::None },
            BotDifficulty::Knight => Profile { noise: KNIGHT_NOISE, awareness: Awareness::Threats, thrift: Thrift::Saver, lookahead: Lookahead::None },
            BotDifficulty::Master => {
                Profile { noise: 0.0, awareness: Awareness::Threats, thrift: Thrift::Saver, lookahead: Lookahead::Turns(MASTER_TURNS) }
            }
        }
    }

    /// Largest random jitter added to a move's score.
    #[must_use]
    pub(crate) fn noise(&self) -> f64 {
        self.noise
    }

    /// What the planner notices.
    #[must_use]
    pub(crate) fn awareness(&self) -> Awareness {
        self.awareness
    }

    /// How the planner spends.
    #[must_use]
    pub(crate) fn thrift(&self) -> Thrift {
        self.thrift
    }

    /// How far the planner looks ahead.
    #[must_use]
    pub(crate) fn lookahead(&self) -> Lookahead {
        self.lookahead
    }
}
