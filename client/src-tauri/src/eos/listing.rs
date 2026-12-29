//! A public campaign listing: the attributes a host puts on its EOS lobby, and reading them back.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

/// Lobby bucket every Galactic Conquest listing uses; bump the version when the attributes change.
pub const BUCKET: &str = "gc-conquest:2";
/// Longest attribute value EOS stores (`EOS_LOBBYMODIFICATION_MAX_ATTRIBUTE_LENGTH`).
const MAX_VALUE: usize = 64;
/// Every attribute key a listing writes.
pub const KEYS: [&str; 12] = ["name", "fa", "fb", "planets", "players", "max", "started", "live", "pw", "match", "pin", "play"];

/// The mode of a listed campaign.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ListedPlay {
    /// One team against the AI.
    Coop,
    /// Two teams; what every listing from before co-op was.
    #[default]
    Pvp,
}

/// What a host advertises about its running campaign.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Listing {
    pub name: String,
    #[serde(default)]
    pub play: ListedPlay,
    pub faction_a: String,
    pub faction_b: String,
    /// Planets on the campaign's galaxy map.
    pub planets: u32,
    pub players: u32,
    pub max_players: u32,
    /// Unix seconds when hosting began.
    pub started_at: i64,
    /// True once the campaign left its lobby.
    pub in_progress: bool,
    pub password: bool,
    #[serde(rename = "matchID")]
    pub match_id: String,
    /// SHA-256 of the master's certificate, for the join code's pin.
    pub fingerprint: String,
}

/// A listing found by search, with the host's EOS id.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ListedCampaign {
    pub host: String,
    #[serde(flatten)]
    pub listing: Listing,
}

/// One lobby attribute value.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Value {
    Text(String),
    Number(i64),
}

impl Listing {
    /// The listing as lobby attributes, with text cut to what EOS stores.
    pub fn attributes(&self) -> Vec<(&'static str, Value)> {
        let text = |value: &str| Value::Text(clip(value));
        vec![
            ("name", text(&self.name)),
            ("fa", text(&self.faction_a)),
            ("fb", text(&self.faction_b)),
            ("planets", Value::Number(i64::from(self.planets))),
            ("players", Value::Number(i64::from(self.players))),
            ("max", Value::Number(i64::from(self.max_players))),
            ("started", Value::Number(self.started_at)),
            ("live", Value::Number(i64::from(self.in_progress))),
            ("pw", Value::Number(i64::from(self.password))),
            ("match", text(&self.match_id)),
            ("pin", text(&self.fingerprint)),
            ("play", text(match self.play {
                ListedPlay::Coop => "coop",
                ListedPlay::Pvp => "pvp",
            })),
        ]
    }

    /// Reads a listing back; `None` when an attribute is missing or the join details are malformed.
    pub fn from_attributes(values: &HashMap<String, Value>) -> Option<Self> {
        let text = |key: &str| match values.get(key)? {
            Value::Text(text) => Some(text.clone()),
            Value::Number(_) => None,
        };
        let number = |key: &str| match values.get(key)? {
            Value::Number(number) => Some(*number),
            Value::Text(_) => None,
        };
        let listing = Self {
            name: text("name")?,
            // A listing without the attribute is from before co-op and must still be shown.
            play: if text("play").as_deref() == Some("coop") { ListedPlay::Coop } else { ListedPlay::Pvp },
            faction_a: text("fa")?,
            faction_b: text("fb")?,
            planets: u32::try_from(number("planets")?).ok()?,
            players: u32::try_from(number("players")?).ok()?,
            max_players: u32::try_from(number("max")?).ok()?,
            started_at: number("started")?,
            in_progress: number("live")? != 0,
            password: number("pw")? != 0,
            match_id: text("match")?,
            fingerprint: text("pin")?,
        };
        listing.joinable().then_some(listing)
    }

    /// True when the campaign id and pin are well formed, so a join code can be built from them.
    fn joinable(&self) -> bool {
        let id_ok = (4..=64).contains(&self.match_id.len())
            && self.match_id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
        let pin_ok = self.fingerprint.len() == 64 && self.fingerprint.chars().all(|c| c.is_ascii_hexdigit());
        id_ok && pin_ok
    }

    /// The listing with text fields cut to what EOS stores, as a search would return it.
    #[cfg(test)]
    fn clipped(&self) -> Self {
        Self {
            name: clip(&self.name),
            faction_a: clip(&self.faction_a),
            faction_b: clip(&self.faction_b),
            ..self.clone()
        }
    }
}

/// `text` cut to `MAX_VALUE` bytes on a character boundary.
fn clip(text: &str) -> String {
    let mut end = text.len().min(MAX_VALUE);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    text[..end].to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A valid listing.
    fn sample() -> Listing {
        Listing {
            name: "Friday night".into(),
            play: ListedPlay::Coop,
            faction_a: "Rebel Alliance".into(),
            faction_b: "Galactic Empire".into(),
            planets: 20,
            players: 3,
            max_players: 16,
            started_at: 1_795_000_000,
            in_progress: true,
            password: false,
            match_id: "k3m9qxAB".into(),
            fingerprint: "ab".repeat(32),
        }
    }

    /// The attributes as a search result's map.
    fn as_map(listing: &Listing) -> HashMap<String, Value> {
        listing.attributes().into_iter().map(|(key, value)| (key.to_owned(), value)).collect()
    }

    #[test]
    fn a_listing_round_trips_through_lobby_attributes() {
        let listing = sample();
        assert_eq!(Listing::from_attributes(&as_map(&listing)), Some(listing));
        let written: Vec<&str> = sample().attributes().into_iter().map(|(key, _)| key).collect();
        assert_eq!(written, KEYS);
    }

    #[test]
    fn a_listing_from_before_co_op_is_shown_as_pvp() {
        let mut old = as_map(&sample());
        old.remove("play");
        assert_eq!(Listing::from_attributes(&old), Some(Listing { play: ListedPlay::Pvp, ..sample() }));
    }

    #[test]
    fn long_text_is_cut_on_a_character_boundary() {
        let listing = Listing { name: "é".repeat(40), ..sample() };
        let read = Listing::from_attributes(&as_map(&listing)).expect("listing");
        assert_eq!(read.name, "é".repeat(32));
        assert_eq!(read, listing.clipped());
    }

    #[test]
    fn listings_without_usable_join_details_are_dropped() {
        assert_eq!(Listing::from_attributes(&as_map(&Listing { fingerprint: "nope".into(), ..sample() })), None);
        assert_eq!(Listing::from_attributes(&as_map(&Listing { match_id: "a/b".into(), ..sample() })), None);
        let mut missing = as_map(&sample());
        missing.remove("planets");
        assert_eq!(Listing::from_attributes(&missing), None);
    }
}
