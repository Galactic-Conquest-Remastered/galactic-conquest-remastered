//! What kind of game a campaign is: one player against the AI, a team against the AI, or team against team.

use serde::{Deserialize, Serialize};

/// How a campaign is played; fixed when it is created.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Play {
    /// One human against the AI.
    Singleplayer,
    /// A team of humans against the AI.
    Coop,
    /// Two teams of humans.
    #[default]
    Pvp,
}

impl Play {
    /// True when exactly one human plays, so nothing waits on, votes with, or times anyone.
    #[must_use]
    pub const fn is_solo(self) -> bool {
        matches!(self, Play::Singleplayer)
    }
}
