//! Campaign chat on the wire: one line, its channel, the limits, and why a line was refused.

use gc_content::Side;
use gc_domain::{Millis, PlayerId};
use serde::{Deserialize, Serialize};

/// Longest chat line in characters. Long enough for a sentence, short enough that one line plus a
/// 32-character name fits two in-game admin chat lines.
pub const MAX_CHAT_CHARS: usize = 160;

/// Who a chat line is for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ChatChannel {
    /// Everyone in the campaign and the battle.
    All,
    /// The speaker's side only.
    Team,
}

/// One line of the campaign chat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatLine {
    /// Position in the campaign's log; grows by one per line.
    pub seq: u64,
    /// When the server took the line.
    pub at: Millis,
    /// Who may read it.
    pub channel: ChatChannel,
    /// The speaker's side; for a team line, the side that may read it.
    pub side: Option<Side>,
    /// The speaker's seat; `None` for a notice from the server about someone, who has none.
    pub player: Option<PlayerId>,
    /// The speaker's display name when the line was said.
    pub name: String,
    /// The text, already cleaned.
    pub text: String,
}

impl ChatLine {
    /// True when a seat on `side` may read the line.
    #[must_use]
    pub fn visible_to(&self, side: Option<Side>) -> bool {
        match self.channel {
            ChatChannel::All => true,
            ChatChannel::Team => self.side.is_some() && self.side == side,
        }
    }
}

/// Why the server refused a chat line.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ChatRefusal {
    /// The seat sent lines too fast.
    RateLimited,
    /// Nothing was left after cleaning.
    Empty,
    /// The line is longer than [`MAX_CHAT_CHARS`].
    TooLong,
    /// Team chat needs a side.
    NoTeam,
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A line on `channel` from a speaker on `side`.
    fn line(channel: ChatChannel, side: Option<Side>) -> ChatLine {
        ChatLine { seq: 1, at: Millis::new(0), channel, side, player: Some(PlayerId::new(0)), name: "Han".into(), text: "hi".into() }
    }

    #[test]
    fn team_lines_reach_only_their_side() {
        let team = line(ChatChannel::Team, Some(Side::A));
        assert!(team.visible_to(Some(Side::A)));
        assert!(!team.visible_to(Some(Side::B)));
        assert!(!team.visible_to(None));
    }

    #[test]
    fn all_lines_reach_everyone() {
        assert!(line(ChatChannel::All, None).visible_to(Some(Side::B)));
    }
}
