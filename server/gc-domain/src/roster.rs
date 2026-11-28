//! Who is in the campaign: seats, names, sides, presence, Kyber identity, mod sync, and connection health.

use std::collections::BTreeMap;

use gc_content::Side;
use serde::{Deserialize, Serialize};

use crate::health::Health;
use crate::ids::PlayerId;

/// Longest display name, in UTF-16 units as the client counts them.
pub const MAX_NAME_LEN: usize = 32;
/// Longest Kyber user id or persona name.
pub const MAX_KYBER_FIELD_LEN: usize = 64;

/// Whether a seat plays or only watches.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
    /// Plays on a side.
    Player,
    /// Watches only.
    Observer,
}

/// A player's Battlefront identity as Kyber reports it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KyberIdentity {
    /// Kyber user id (no whitespace).
    pub user_id: String,
    /// In-game persona name.
    pub persona: String,
}

/// A player's own progress downloading the campaign mods.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SyncStatus {
    /// Every mod is installed.
    Synced,
    /// Some mods are missing.
    Missing,
    /// Downloads are running.
    Downloading,
    /// A download failed.
    Failed,
}

/// One mod sync report.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModSync {
    /// Mods installed.
    pub synced: u32,
    /// Mods required.
    pub total: u32,
    /// Overall status.
    pub status: SyncStatus,
}

/// One seat.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Player {
    /// Display name.
    pub name: String,
    /// Side, or `None` while unassigned.
    pub side: Option<Side>,
    /// Player or observer.
    pub role: Role,
    /// True while the client holds a live connection.
    pub connected: bool,
    /// Battlefront identity, once the client reports it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kyber: Option<KyberIdentity>,
    /// Latest mod sync report.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mod_sync: Option<ModSync>,
    /// Connection health.
    #[serde(default)]
    pub health: Health,
    /// True once the seat's client opened a socket; a seat still inside its claim window has not.
    #[serde(default = "already_claimed")]
    pub claimed: bool,
}

/// Seats saved before claims were tracked count as claimed.
fn already_claimed() -> bool {
    true
}

impl Player {
    /// True when the seat takes a slot: connected, or a new join still waiting for its first socket.
    #[must_use]
    pub fn holds_slot(&self) -> bool {
        self.role == Role::Player && (self.connected || !self.claimed)
    }

    /// True when the seat plays on `side`.
    #[must_use]
    pub fn plays_on(&self, side: Side) -> bool {
        self.role == Role::Player && self.side == Some(side)
    }

    /// True when the seat plays on `side` and is connected.
    #[must_use]
    pub fn active_on(&self, side: Side) -> bool {
        self.plays_on(side) && self.connected
    }

    /// The name the battle roster and match stats use.
    #[must_use]
    pub fn battle_name(&self) -> &str {
        self.kyber.as_ref().map_or(&self.name, |kyber| &kyber.persona)
    }
}

/// Every seat, ordered by seat number.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Roster {
    players: BTreeMap<PlayerId, Player>,
}

impl Roster {
    /// Looks up a seat.
    #[must_use]
    pub fn get(&self, id: PlayerId) -> Option<&Player> {
        self.players.get(&id)
    }

    /// Looks up a seat for change.
    pub fn get_mut(&mut self, id: PlayerId) -> Option<&mut Player> {
        self.players.get_mut(&id)
    }

    /// True when the seat has joined.
    #[must_use]
    pub fn contains(&self, id: PlayerId) -> bool {
        self.players.contains_key(&id)
    }

    /// Adds a seat.
    pub fn insert(&mut self, id: PlayerId, player: Player) {
        self.players.insert(id, player);
    }

    /// Removes a seat and returns it.
    pub fn remove(&mut self, id: PlayerId) -> Option<Player> {
        self.players.remove(&id)
    }

    /// Every seat in seat order.
    pub fn iter(&self) -> impl Iterator<Item = (PlayerId, &Player)> {
        self.players.iter().map(|(id, player)| (*id, player))
    }

    /// Every seat for change.
    pub fn iter_mut(&mut self) -> impl Iterator<Item = (PlayerId, &mut Player)> {
        self.players.iter_mut().map(|(id, player)| (*id, player))
    }

    /// Seats playing on `side`, connected or not.
    #[must_use]
    pub fn members(&self, side: Side) -> Vec<PlayerId> {
        self.iter().filter(|(_, player)| player.plays_on(side)).map(|(id, _)| id).collect()
    }

    /// Seats on `side` that take a slot: connected, or joined and not yet connected.
    #[must_use]
    pub fn slot_count(&self, side: Side) -> usize {
        self.players.values().filter(|player| player.side == Some(side) && player.holds_slot()).count()
    }

    /// Seats on either side or none that take a slot.
    #[must_use]
    pub fn slot_total(&self) -> usize {
        self.players.values().filter(|player| player.holds_slot()).count()
    }

    /// Connected seats playing on `side`.
    #[must_use]
    pub fn active(&self, side: Side) -> Vec<PlayerId> {
        self.iter().filter(|(_, player)| player.active_on(side)).map(|(id, _)| id).collect()
    }

    /// Seats with the player role.
    #[must_use]
    pub fn playing_count(&self) -> usize {
        self.players.values().filter(|player| player.role == Role::Player).count()
    }

    /// Connected seats with the player role: the players in the game. An offline seat only remembers its side.
    #[must_use]
    pub fn connected_playing_count(&self) -> usize {
        self.players.values().filter(|player| player.role == Role::Player && player.connected).count()
    }

    /// True when any human plays on `side`.
    #[must_use]
    pub fn has_human_on(&self, side: Side) -> bool {
        self.players.values().any(|player| player.plays_on(side))
    }

    /// True when any seat is connected.
    #[must_use]
    pub fn anyone_connected(&self) -> bool {
        self.players.values().any(|player| player.connected)
    }

    /// The seat holding a Kyber user id, if any.
    #[must_use]
    pub fn by_kyber_user(&self, user_id: &str) -> Option<PlayerId> {
        self.iter().find(|(_, player)| player.kyber.as_ref().is_some_and(|kyber| kyber.user_id == user_id)).map(|(id, _)| id)
    }

    /// Finds the seat for a Kyber stats row: user id, exact persona, exact name, then case-insensitive names.
    #[must_use]
    pub fn match_battle_player(&self, user_id: Option<&str>, persona: Option<&str>) -> Option<PlayerId> {
        if let Some(found) = user_id.map(str::trim).filter(|id| !id.is_empty()).and_then(|id| self.by_kyber_user(id)) {
            return Some(found);
        }
        let name = persona.map(str::trim).filter(|name| !name.is_empty())?;
        let persona_of = |player: &Player| player.kyber.as_ref().map(|kyber| kyber.persona.clone());
        let lower = name.to_lowercase();
        let tests: [&dyn Fn(&Player) -> bool; 5] = [
            &|player| persona_of(player).as_deref() == Some(name),
            &|player| player.name == name,
            &|player| persona_of(player).is_some_and(|persona| persona.trim().to_lowercase() == lower),
            &|player| player.name.trim().to_lowercase() == lower,
            &|player| strip_instance_tag(&player.name).trim().to_lowercase() == lower,
        ];
        tests.iter().find_map(|test| self.iter().find(|(_, player)| test(player)).map(|(id, _)| id))
    }
}

/// Strips a trailing dev-instance tag such as ` [d]` from a seat's display name.
fn strip_instance_tag(name: &str) -> &str {
    let trimmed = name.trim();
    if let Some(body) = trimmed.strip_suffix(']')
        && let Some((base, tag)) = body.rsplit_once(" [")
        && !tag.is_empty()
        && tag.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return base;
    }
    trimmed
}

/// Trims and checks a display name: 1 to 32 UTF-16 units, no control characters.
#[must_use]
pub fn clean_name(raw: &str) -> Option<String> {
    let name = raw.trim();
    let length = name.encode_utf16().count();
    ((1..=MAX_NAME_LEN).contains(&length) && !has_control_chars(name)).then(|| name.to_owned())
}

/// True when the text contains an ASCII control character.
#[must_use]
pub fn has_control_chars(text: &str) -> bool {
    text.chars().any(|c| c <= '\u{1f}' || c == '\u{7f}')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_trimmed_and_bounded() {
        assert_eq!(clean_name("  Han  ").as_deref(), Some("Han"));
        assert_eq!(clean_name("   "), None);
        assert_eq!(clean_name(&"x".repeat(33)), None);
        assert_eq!(clean_name("bad\u{7}name"), None);
    }

    #[test]
    fn name_length_counts_utf16_units_like_the_client() {
        assert_eq!(clean_name(&"😀".repeat(16)).map(|n| n.chars().count()), Some(16));
        assert_eq!(clean_name(&"😀".repeat(17)), None);
    }
}
