//! Difficulty profiles: how carefully each shared difficulty level plans its turn.

use gc_domain::BotDifficulty;

/// Score jitter for padawan, in planet-worth units: often enough to pick a lesser move, rarely a pointless one.
const PADAWAN_NOISE: f64 = 0.9;
/// Score jitter for knight: breaks near-ties so its play is not fully predictable.
const KNIGHT_NOISE: f64 = 0.1;
/// Shop focus per level: the exponent on each row's value before the draw. Padawan buys in proportion to value
/// (often a lesser row), knight mostly the best rows, master nearly always; every level still mixes types.
const PADAWAN_FOCUS: f64 = 1.0;
/// Knight's shop focus.
const KNIGHT_FOCUS: f64 = 2.5;
/// Master's shop focus.
const MASTER_FOCUS: f64 = 4.0;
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
    focus: f64,
    awareness: Awareness,
    /// True when the level keeps credits for one shop target (see `saving`); false spends everything.
    saves: bool,
    lookahead: Lookahead,
}

impl Profile {
    /// The knobs of a shared difficulty level.
    #[must_use]
    pub(crate) fn new(level: BotDifficulty) -> Self {
        match level {
            BotDifficulty::Padawan => Profile { noise: PADAWAN_NOISE, focus: PADAWAN_FOCUS, awareness: Awareness::Myopic, saves: false, lookahead: Lookahead::None },
            BotDifficulty::Knight => Profile { noise: KNIGHT_NOISE, focus: KNIGHT_FOCUS, awareness: Awareness::Threats, saves: true, lookahead: Lookahead::None },
            BotDifficulty::Master => {
                Profile { noise: 0.0, focus: MASTER_FOCUS, awareness: Awareness::Threats, saves: true, lookahead: Lookahead::Turns(MASTER_TURNS) }
            }
        }
    }

    /// Largest random jitter added to a move's score.
    #[must_use]
    pub(crate) fn noise(&self) -> f64 {
        self.noise
    }

    /// Exponent on shop row values before the draw.
    #[must_use]
    pub(crate) fn focus(&self) -> f64 {
        self.focus
    }

    /// What the planner notices.
    #[must_use]
    pub(crate) fn awareness(&self) -> Awareness {
        self.awareness
    }

    /// True when the planner saves for a shop target.
    #[must_use]
    pub(crate) fn saves(&self) -> bool {
        self.saves
    }

    /// How far the planner looks ahead.
    #[must_use]
    pub(crate) fn lookahead(&self) -> Lookahead {
        self.lookahead
    }
}
