//! Battlefront unlock catalogs: per-class gun ladders, star cards by rank, and weapon attachments.

use serde::{Deserialize, Serialize};

use crate::issue::Issue;

/// The only schema version of `weapon-tiers.json` and `unlock-tiers.json`.
const SCHEMA_VERSION: u64 = 1;

/// One unlockable gun and the gun-tier rung that grants it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Gun {
    /// Battlefront unlock bit.
    pub bit: u32,
    /// Gun-tier rung (1 to 4) that grants it; rung 0 is the default class gun.
    pub tier: u32,
    /// Optional display name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// Gun ladders per trooper class.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct WeaponTiers {
    /// Assault guns.
    #[serde(default)]
    pub assault: Vec<Gun>,
    /// Heavy guns.
    #[serde(default)]
    pub heavy: Vec<Gun>,
    /// Officer guns.
    #[serde(default)]
    pub officer: Vec<Gun>,
    /// Specialist guns.
    #[serde(default)]
    pub specialist: Vec<Gun>,
}

impl WeaponTiers {
    /// Every class's guns in class order.
    pub fn all(&self) -> impl Iterator<Item = &Gun> {
        self.assault.iter().chain(&self.heavy).chain(&self.officer).chain(&self.specialist)
    }
}

/// One star card gated by a native rank.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct StarCard {
    /// Battlefront unlock bit.
    pub bit: u32,
    /// Trooper class name as the game spells it.
    pub class: String,
    /// Native rank that unlocks the card.
    pub rank: u32,
    /// Internal card name.
    pub name: String,
    /// Card kind, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<CardKind>,
}

/// Star card kind.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CardKind {
    /// Passive boost card.
    Boost,
    /// Ability card.
    Ability,
}

/// One weapon's attachment mods in unlock order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachments {
    /// Weapon name.
    pub weapon: String,
    /// The weapon's own unlock bit, when it has one.
    pub weapon_bit: Option<u32>,
    /// Attachment mods; mod `i` is granted by attachment rung `i + 1`.
    pub mods: Vec<AttachmentMod>,
}

/// One attachment mod.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AttachmentMod {
    /// Battlefront unlock bit.
    pub bit: u32,
    /// Weapon part name.
    pub part: String,
}

/// Star cards and attachments from `unlock-tiers.json`.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct UnlockTiers {
    /// Star cards.
    pub cards: Vec<StarCard>,
    /// Attachments per weapon.
    pub attachments: Vec<Attachments>,
}

/// A document carrying a schema version beside its payload.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Versioned<T> {
    schema_version: u64,
    #[serde(flatten)]
    payload: T,
}

/// Parses `weapon-tiers.json`.
///
/// # Errors
/// Returns an issue for a shape error, a wrong schema version, or a rung outside 1 to 4.
pub fn parse_weapon_tiers(text: &str) -> Result<WeaponTiers, Vec<Issue>> {
    let tiers: WeaponTiers = parse_versioned(text)?;
    let bad: Vec<Issue> = tiers
        .all()
        .filter(|gun| !(1..=4).contains(&gun.tier))
        .map(|gun| Issue::new("(root)", format!("Gun bit {} has tier {}; expected 1 to 4", gun.bit, gun.tier)))
        .collect();
    if bad.is_empty() { Ok(tiers) } else { Err(bad) }
}

/// Parses `unlock-tiers.json`.
///
/// # Errors
/// Returns an issue for a shape error, a wrong schema version, or a card rank of 0.
pub fn parse_unlock_tiers(text: &str) -> Result<UnlockTiers, Vec<Issue>> {
    let tiers: UnlockTiers = parse_versioned(text)?;
    let bad: Vec<Issue> = tiers
        .cards
        .iter()
        .filter(|card| card.rank == 0)
        .map(|card| Issue::new("cards", format!("Card bit {} has rank 0; ranks start at 1", card.bit)))
        .collect();
    if bad.is_empty() { Ok(tiers) } else { Err(bad) }
}

/// Parses a versioned document and checks its schema version.
fn parse_versioned<T: for<'de> Deserialize<'de>>(text: &str) -> Result<T, Vec<Issue>> {
    let file: Versioned<T> = serde_json::from_str(text).map_err(|err| vec![Issue::file(err.to_string())])?;
    if file.schema_version == SCHEMA_VERSION {
        Ok(file.payload)
    } else {
        Err(vec![Issue::new("schemaVersion", format!("Expected schemaVersion {SCHEMA_VERSION}"))])
    }
}
