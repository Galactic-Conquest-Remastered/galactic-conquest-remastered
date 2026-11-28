//! The plugin link: newline-delimited JSON between the master and the battle plugin, plus the chat
//! rules that cross it (who said a battle line, and how a campaign line reads in game).

use gc_content::Side;
use gc_domain::{PlayerId, Role, Roster};
use serde::{Deserialize, Serialize};

use crate::{Armed, PluginEvent, RosterRow};

/// Longest line the link reads. A match-end event for a full 64-player roster is far smaller; a
/// longer line means a broken or hostile peer, and the link is closed.
pub const MAX_LINE_BYTES: usize = 256 * 1024;
/// Longest in-game chat line the master sends, in bytes; the plugin's admin chat lines use the same cap.
pub const MAX_GAME_LINE_BYTES: usize = 180;

/// Which in-game chat a battle line was said on.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Channel {
    /// Everyone in the match.
    All,
    /// The speaker's team.
    Team,
}

/// The dialing side's first line: the match and its secret.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
    /// The armed match.
    pub match_key: String,
    /// The match's ingest secret.
    pub secret: String,
}

impl std::fmt::Debug for Hello {
    /// Shows the match key and hides the secret.
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Hello").field("match_key", &self.match_key).field("secret", &"<hidden>").finish()
    }
}

/// A line a player said in the battle (plugin to master).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Said {
    /// All or team chat.
    pub channel: Channel,
    /// The speaker's Kyber team number (0 before they pick one).
    pub team: u32,
    /// The speaker's persona name.
    pub persona: String,
    /// The speaker's Kyber user id, when the plugin could read it.
    #[serde(default)]
    pub user_id: Option<String>,
    /// The raw text.
    pub text: String,
}

/// Campaign chat to show in the battle (master to plugin).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Show {
    /// The Kyber team that may read it; `None` for everyone.
    pub team: Option<u32>,
    /// The in-game lines, already formatted and cut to [`MAX_GAME_LINE_BYTES`].
    pub lines: Vec<String>,
    /// True for history sent when the link opens: kept for players who join, not shown at once.
    pub replay: bool,
}

/// The campaign's current seats (master to plugin), replacing the roster the plugin config launched with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RosterUpdate {
    /// Every seat, in seat order.
    pub players: Vec<RosterRow>,
}

/// One line on the link.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "t", rename_all = "camelCase")]
pub enum Message {
    /// The dialing side proves it holds the match secret.
    Hello(Hello),
    /// Battle chat for the campaign.
    Said(Said),
    /// Campaign chat for the battle.
    Show(Show),
    /// Seats after a join, leave, or side change, so the plugin seats late joiners on their side.
    Roster(RosterUpdate),
    /// A match event, for a plugin that cannot POST to the master.
    Event(Box<PluginEvent>),
}

/// A line that is not a link message.
#[derive(Debug, thiserror::Error)]
#[error("invalid link message: {0}")]
pub struct BadMessage(#[from] serde_json::Error);

impl Message {
    /// Parses one line.
    ///
    /// # Errors
    /// Returns [`BadMessage`] for anything that is not a link message.
    pub fn parse(line: &str) -> Result<Message, BadMessage> {
        Ok(serde_json::from_str(line)?)
    }

    /// The message as one line, newline included.
    ///
    /// # Panics
    /// Never: every message serializes.
    #[must_use]
    pub fn to_line(&self) -> String {
        let mut line = serde_json::to_string(self).expect("link messages serialize");
        line.push('\n');
        line
    }
}

/// The campaign seat and side behind a battle line.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Speaker {
    /// The seat.
    pub player: PlayerId,
    /// The seat's side.
    pub side: Side,
}

/// Finds who said a battle line: a seated player with a side. A team line also needs the speaker's
/// Kyber team to be their own side's team, so it cannot reach the other side's chat.
#[must_use]
pub fn speaker(said: &Said, armed: &Armed, roster: &Roster) -> Option<Speaker> {
    let player = roster.match_battle_player(said.user_id.as_deref(), Some(&said.persona))?;
    let seat = roster.get(player).filter(|seat| seat.role == Role::Player)?;
    let side = seat.side?;
    if said.channel == Channel::Team && armed.teams.get(&said.team) != Some(&side) {
        return None;
    }
    Some(Speaker { player, side })
}

/// The Kyber team number of a side in this battle.
#[must_use]
pub fn team_of(armed: &Armed, side: Side) -> Option<u32> {
    armed.teams.iter().find(|(_, team_side)| **team_side == side).map(|(team, _)| *team)
}

/// A campaign line as in-game chat: `Name: text`, cut into lines of at most [`MAX_GAME_LINE_BYTES`].
/// `|` is dropped from the name so no line can start like one of the plugin's `GCx1|` data lines.
#[must_use]
pub fn game_lines(name: &str, text: &str) -> Vec<String> {
    let prefix = format!("{}: ", name.replace('|', ""));
    let room = MAX_GAME_LINE_BYTES.saturating_sub(prefix.len()).max(1);
    let mut lines = Vec::new();
    let mut part = String::new();
    for c in text.chars() {
        if part.len() + c.len_utf8() > room {
            lines.push(format!("{prefix}{}", part.trim_end()));
            part.clear();
        }
        part.push(c);
    }
    lines.push(format!("{prefix}{}", part.trim()));
    lines
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use gc_domain::{KyberIdentity, Player};

    use super::*;

    /// A match with team 1 as side a and team 2 as side b.
    fn armed() -> Armed {
        Armed { match_key: "k".into(), secret: "s".into(), teams: BTreeMap::from([(1, Side::A), (2, Side::B)]) }
    }

    /// Leia (a) and Vader (b) playing, and an observer on a.
    fn roster() -> Roster {
        let mut roster = Roster::default();
        let seat = |name: &str, side, role| Player {
            name: name.into(),
            side,
            role,
            connected: true,
            kyber: Some(KyberIdentity { user_id: format!("id-{name}"), persona: name.into() }),
            mod_sync: None,
            claimed: true,
            health: gc_domain::Health::default(),
        };
        roster.insert(PlayerId::new(0), seat("Leia", Some(Side::A), Role::Player));
        roster.insert(PlayerId::new(1), seat("Vader", Some(Side::B), Role::Player));
        roster.insert(PlayerId::new(2), seat("Watcher", Some(Side::A), Role::Observer));
        roster
    }

    /// A battle line from `persona` on `team`.
    fn said(persona: &str, channel: Channel, team: u32) -> Said {
        Said { channel, team, persona: persona.into(), user_id: None, text: "hi".into() }
    }

    #[test]
    fn a_seated_player_is_found_by_persona() {
        let found = speaker(&said("Vader", Channel::All, 2), &armed(), &roster());
        assert_eq!(found, Some(Speaker { player: PlayerId::new(1), side: Side::B }));
    }

    #[test]
    fn team_chat_from_the_wrong_team_and_strangers_and_observers_are_dropped() {
        assert_eq!(speaker(&said("Vader", Channel::Team, 1), &armed(), &roster()), None);
        assert_eq!(speaker(&said("Stranger", Channel::All, 1), &armed(), &roster()), None);
        assert_eq!(speaker(&said("Watcher", Channel::All, 1), &armed(), &roster()), None);
    }

    #[test]
    fn sides_map_to_their_battle_team() {
        assert_eq!(team_of(&armed(), Side::B), Some(2));
    }

    #[test]
    fn game_lines_name_the_speaker_and_stay_under_the_cap() {
        assert_eq!(game_lines("GC|R1", "hello"), ["GCR1: hello"]);
        let long = game_lines("Han", &"é".repeat(200));
        assert_eq!(long.len(), 3);
        assert!(long.iter().all(|line| line.len() <= MAX_GAME_LINE_BYTES && line.starts_with("Han: ")));
    }

    #[test]
    fn messages_round_trip_and_hide_the_secret() {
        let hello = Message::Hello(Hello { match_key: "k".into(), secret: "s3cret".into() });
        assert_eq!(hello.to_line(), "{\"t\":\"hello\",\"matchKey\":\"k\",\"secret\":\"s3cret\"}\n");
        assert_eq!(Message::parse(hello.to_line().trim()).unwrap(), hello);
        assert!(!format!("{hello:?}").contains("s3cret"));
        let said = Message::parse(r#"{"t":"said","channel":"team","team":1,"persona":"Leia","text":"go"}"#).unwrap();
        assert!(matches!(said, Message::Said(Said { channel: Channel::Team, .. })));
    }

    #[test]
    fn a_roster_update_carries_the_plugin_configs_row_shape() {
        let row = RosterRow { player_id: "3".into(), name: "Late".into(), side: Some(Side::B), kyber_user_id: None };
        let update = Message::Roster(RosterUpdate { players: vec![row] });
        assert_eq!(update.to_line(), "{\"t\":\"roster\",\"players\":[{\"playerID\":\"3\",\"name\":\"Late\",\"side\":\"b\"}]}\n");
        assert_eq!(Message::parse(update.to_line().trim()).unwrap(), update);
    }

    #[test]
    fn the_plugins_match_end_body_with_an_event_tag_is_an_event() {
        let line = r#"{"t":"event","kind":"match-end","matchKey":"k","winnerTeam":1,"players":[],"map":"Endor","teamScore":{"1":3}}"#;
        let Message::Event(event) = Message::parse(line).unwrap() else { panic!("expected an event") };
        assert_eq!((event.match_key.as_str(), event.winner_team), ("k", Some(1)));
    }
}
