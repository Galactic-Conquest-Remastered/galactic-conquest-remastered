//! One campaign's chat: takes lines from seats and from the battle, numbers and logs them, and says who
//! may read them. Chat is not campaign state; the rules never see it.

mod log;
mod text;

use std::collections::VecDeque;
use std::path::PathBuf;

use gc_content::Side;
use gc_domain::{Millis, PlayerId};
use gc_protocol::{ChatChannel, ChatLine, ChatRefusal};
use serde::{Deserialize, Serialize};

pub use log::ChatLog;

/// Lines kept in memory; a socket is sent the ones it may read when it connects. Enough to fill the
/// chat window a few times over; more makes every connect frame bigger.
const RECENT: usize = 100;
/// GC lines replayed to a player who joins a battle, per the chat design.
pub const BATTLE_REPLAY: usize = 10;

/// Where a line was said.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    /// In the campaign window.
    Map,
    /// In a Kyber battle.
    Battle,
}

/// One logged line and where it was said.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    /// The line.
    #[serde(flatten)]
    pub line: ChatLine,
    /// Where it was said; lines from a battle are not sent back into it.
    pub origin: Origin,
}

/// A line someone said, before the server takes it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Said {
    /// The speaker's seat; `None` for a server notice.
    pub player: Option<PlayerId>,
    /// The speaker's display name.
    pub name: String,
    /// The speaker's side.
    pub side: Option<Side>,
    /// Who may read it.
    pub channel: ChatChannel,
    /// The raw text.
    pub text: String,
    /// Where it was said.
    pub origin: Origin,
}

/// The chat of one campaign.
#[derive(Debug)]
pub struct Chat {
    recent: VecDeque<Entry>,
    next_seq: u64,
    log: ChatLog,
}

impl Chat {
    /// Loads the campaign's chat file and starts appending to it.
    ///
    /// # Errors
    /// Fails when the file exists but cannot be read or trimmed.
    pub fn open(path: PathBuf) -> anyhow::Result<Self> {
        let (log, entries) = ChatLog::open(path)?;
        let next_seq = entries.last().map_or(1, |entry| entry.line.seq + 1);
        let skip = entries.len().saturating_sub(RECENT);
        Ok(Self { recent: entries.into_iter().skip(skip).collect(), next_seq, log })
    }

    /// Cleans, numbers, logs, and keeps a line said at `at`.
    ///
    /// # Errors
    /// Returns a [`ChatRefusal`] for empty or over-long seat text and for team chat without a side.
    pub fn post(&mut self, said: &Said, at: Millis) -> Result<ChatLine, ChatRefusal> {
        if said.channel == ChatChannel::Team && said.side.is_none() {
            return Err(ChatRefusal::NoTeam);
        }
        let text = match said.origin {
            Origin::Map => text::clean(&said.text)?,
            Origin::Battle => text::clip(&said.text).ok_or(ChatRefusal::Empty)?,
        };
        let name = text::name(&said.name);
        let line = ChatLine { seq: self.next_seq, at, channel: said.channel, side: said.side, player: said.player, name, text };
        self.next_seq += 1;
        let entry = Entry { line: line.clone(), origin: said.origin };
        self.log.append(&entry);
        if self.recent.len() == RECENT {
            self.recent.pop_front();
        }
        self.recent.push_back(entry);
        Ok(line)
    }

    /// The recent lines a seat on `side` may read, oldest first; team lines only from `team_since` on (when the
    /// seat joined that side), so switching sides never shows the new side's earlier team talk.
    #[must_use]
    pub fn history(&self, side: Option<Side>, team_since: Millis) -> Vec<ChatLine> {
        self.recent
            .iter()
            .map(|entry| &entry.line)
            .filter(|line| line.visible_to(side) && (line.channel != ChatChannel::Team || line.at >= team_since))
            .cloned()
            .collect()
    }

    /// The last [`BATTLE_REPLAY`] lines said in the campaign window, oldest first.
    #[must_use]
    pub fn battle_replay(&self) -> Vec<ChatLine> {
        let said_here: Vec<&ChatLine> = self.recent.iter().filter(|entry| entry.origin == Origin::Map).map(|entry| &entry.line).collect();
        said_here[said_here.len().saturating_sub(BATTLE_REPLAY)..].iter().map(|line| (*line).clone()).collect()
    }

    /// Writes the queued log lines and stops.
    pub async fn finish(self) {
        self.log.finish().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A line from seat 1, Leia.
    fn said(text: &str, channel: ChatChannel, side: Option<Side>, origin: Origin) -> Said {
        Said { player: Some(PlayerId::new(1)), name: "Leia".into(), side, channel, text: text.into(), origin }
    }

    /// The chat whose log lives in `dir`.
    fn open(dir: &tempfile::TempDir) -> Chat {
        Chat::open(dir.path().join("chat.jsonl")).unwrap()
    }

    #[tokio::test]
    async fn lines_are_numbered_and_team_lines_stay_on_their_side() {
        let dir = tempfile::tempdir().unwrap();
        let mut chat = open(&dir);
        let all = chat.post(&said("hello", ChatChannel::All, Some(Side::A), Origin::Map), Millis::new(5)).unwrap();
        let team = chat.post(&said("flank", ChatChannel::Team, Some(Side::A), Origin::Map), Millis::new(6)).unwrap();
        assert_eq!((all.seq, team.seq), (1, 2));
        assert_eq!(chat.history(Some(Side::B), Millis::new(0)), std::slice::from_ref(&all));
        assert_eq!(chat.history(Some(Side::A), Millis::new(0)), [all, team]);
        chat.finish().await;
    }

    #[tokio::test]
    async fn team_chat_without_a_side_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let mut chat = open(&dir);
        assert_eq!(chat.post(&said("hi", ChatChannel::Team, None, Origin::Map), Millis::new(0)), Err(ChatRefusal::NoTeam));
        chat.finish().await;
    }

    #[tokio::test]
    async fn a_reopened_log_keeps_its_lines_and_numbering() {
        let dir = tempfile::tempdir().unwrap();
        let mut chat = open(&dir);
        chat.post(&said("one", ChatChannel::All, None, Origin::Map), Millis::new(1)).unwrap();
        chat.finish().await;
        let mut chat = open(&dir);
        let next = chat.post(&said("two", ChatChannel::All, None, Origin::Battle), Millis::new(2)).unwrap();
        assert_eq!(next.seq, 2);
        assert_eq!(chat.history(None, Millis::new(0)).len(), 2);
        chat.finish().await;
    }

    #[tokio::test]
    async fn a_corrupt_or_torn_log_still_opens_and_keeps_appending() {
        let dir = tempfile::tempdir().unwrap();
        let mut chat = open(&dir);
        chat.post(&said("one", ChatChannel::All, None, Origin::Map), Millis::new(1)).unwrap();
        chat.finish().await;
        let path = dir.path().join("chat.jsonl");
        let mut bytes = std::fs::read(&path).unwrap();
        bytes.extend_from_slice(b"\xff\xfe junk\n{\"seq\":2,\"tor");
        std::fs::write(&path, bytes).unwrap();
        let mut chat = open(&dir);
        chat.post(&said("two", ChatChannel::All, None, Origin::Map), Millis::new(2)).unwrap();
        chat.finish().await;
        let chat = open(&dir);
        let texts: Vec<String> = chat.history(None, Millis::new(0)).into_iter().map(|line| line.text).collect();
        assert_eq!(texts, ["one", "two"]);
        chat.finish().await;
    }

    #[tokio::test]
    async fn the_battle_replay_holds_only_campaign_lines() {
        let dir = tempfile::tempdir().unwrap();
        let mut chat = open(&dir);
        for n in 0..12 {
            chat.post(&said(&format!("map {n}"), ChatChannel::All, None, Origin::Map), Millis::new(n)).unwrap();
        }
        chat.post(&said("from the battle", ChatChannel::All, None, Origin::Battle), Millis::new(20)).unwrap();
        let replay = chat.battle_replay();
        assert_eq!(replay.len(), BATTLE_REPLAY);
        assert_eq!(replay.last().map(|line| line.text.as_str()), Some("map 11"));
        chat.finish().await;
    }
}
