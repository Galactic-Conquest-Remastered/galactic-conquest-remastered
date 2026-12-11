//! Faction definitions: the reinforcements, vehicles, and heroes a side can buy, with their Kyber kits.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::issue::Issue;
use crate::slug::Slug;

/// The only faction file schema version.
const SCHEMA_VERSION: u64 = 1;

/// Shop category of a faction item.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ItemCategory {
    /// Special trooper reinforcements.
    Reinforcements,
    /// Ground vehicles.
    Vehicles,
    /// Heroes.
    Heroes,
}

impl ItemCategory {
    /// The category id used in shop rules and catalogs.
    #[must_use]
    pub const fn id(self) -> &'static str {
        match self {
            ItemCategory::Reinforcements => "reinforcements",
            ItemCategory::Vehicles => "vehicles",
            ItemCategory::Heroes => "heroes",
        }
    }

    /// The category for a shop category id, if it is a faction item category.
    #[must_use]
    pub fn from_id(id: &str) -> Option<Self> {
        [ItemCategory::Reinforcements, ItemCategory::Vehicles, ItemCategory::Heroes]
            .into_iter()
            .find(|category| category.id() == id)
    }

    /// True when bots on a side with humans get their own quota of this category (heroes stay with players).
    #[must_use]
    pub fn has_bot_quota(id: &str) -> bool {
        matches!(Self::from_id(id), Some(ItemCategory::Reinforcements | ItemCategory::Vehicles))
    }
}

/// Trooper classes that own a gun-tier ladder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TrooperClass {
    /// Assault class.
    Assault,
    /// Heavy class.
    Heavy,
    /// Officer class.
    Officer,
    /// Specialist class.
    Specialist,
}

/// A game mod an item exists only in: the shop offers the item only when the campaign's mod list has it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum RequiredMod {
    /// Battlefront+ and its add-ons.
    BattlefrontPlus,
}

impl RequiredMod {
    /// Every mod an item can require.
    pub const ALL: [RequiredMod; 1] = [RequiredMod::BattlefrontPlus];

    /// True when the mod adds guns and star cards the game's unlock list has no bit for, so the shop cannot gate them.
    #[must_use]
    pub const fn adds_ungated_gear(self) -> bool {
        matches!(self, RequiredMod::BattlefrontPlus)
    }

    /// True when a campaign running `mods` sells gun and star-card upgrades and limits gear by them.
    #[must_use]
    pub fn gear_is_limited(mods: &[RequiredMod]) -> bool {
        !mods.iter().any(|required| required.adds_ungated_gear())
    }
}

/// Kyber kit asset paths for one item.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ItemKits {
    /// Kit asset paths the battle plugin counts and limits.
    #[serde(default)]
    pub kits: Vec<String>,
}

/// One purchasable faction item.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Item {
    /// Item id, unique within the faction.
    pub id: Slug,
    /// Display name.
    pub name: String,
    /// Shop category.
    pub category: ItemCategory,
    /// Kyber kits, when the item is tracked in battle.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kyber: Option<ItemKits>,
    /// The mod the item exists in; none for a base-game item.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requires: Option<RequiredMod>,
}

impl Item {
    /// Kit asset paths for this item, or none.
    #[must_use]
    pub fn kits(&self) -> &[String] {
        self.kyber.as_ref().map_or(&[], |kyber| kyber.kits.as_slice())
    }

    /// True when a campaign running `mods` offers this item.
    #[must_use]
    pub fn offered_with(&self, mods: &[RequiredMod]) -> bool {
        self.requires.is_none_or(|required| mods.contains(&required))
    }
}

/// Faction-wide Kyber settings.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct FactionKyber {
    /// Kit spawned when every limited kit is exhausted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_kit: Option<String>,
}

/// A validated faction definition.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Faction {
    /// Faction id (matches its file stem).
    pub id: Slug,
    /// Display name.
    pub name: String,
    /// Optional description.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Purchasable items; ids are unique.
    pub items: Vec<Item>,
    /// Faction-wide Kyber settings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kyber: Option<FactionKyber>,
}

/// File shape of a faction: the faction plus its schema version.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct FactionFile {
    schema_version: u64,
    #[serde(flatten)]
    faction: Faction,
}

impl Faction {
    /// Looks up an item by id.
    #[must_use]
    pub fn item(&self, id: &str) -> Option<&Item> {
        self.items.iter().find(|item| item.id.as_str() == id)
    }
}

/// Parses and validates one faction file; `file_stem` must equal the id when given.
///
/// # Errors
/// Returns the issues found: JSON or shape errors, empty names, duplicate item ids, or a stem mismatch.
pub fn parse_faction(text: &str, file_stem: Option<&str>) -> Result<Faction, Vec<Issue>> {
    let file: FactionFile = serde_json::from_str(text).map_err(|err| vec![Issue::file(err.to_string())])?;
    let faction = file.faction;
    let mut issues = Vec::new();
    if file.schema_version != SCHEMA_VERSION {
        issues.push(Issue::new("schemaVersion", format!("Expected schemaVersion {SCHEMA_VERSION}")));
    }
    if let Some(stem) = file_stem.filter(|stem| *stem != faction.id.as_str()) {
        issues.push(Issue::new("id", format!("Faction id \"{}\" must match file stem \"{stem}\"", faction.id)));
    }
    if faction.name.is_empty() {
        issues.push(Issue::new("name", "Faction name must not be empty"));
    }
    if faction.items.is_empty() {
        issues.push(Issue::new("items", "A faction needs at least one item"));
    }
    let mut seen = HashSet::new();
    for (index, item) in faction.items.iter().enumerate() {
        if item.name.is_empty() {
            issues.push(Issue::new(format!("items.{index}.name"), "Item name must not be empty"));
        }
        if !seen.insert(item.id.as_str()) {
            issues.push(Issue::new(format!("items.{index}.id"), format!("Duplicate item id \"{}\"", item.id)));
        }
    }
    if issues.is_empty() { Ok(faction) } else { Err(issues) }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn faction(items: &serde_json::Value) -> String {
        json!({ "schemaVersion": 1, "id": "rebels", "name": "Rebels", "items": items }).to_string()
    }

    #[test]
    fn parses_items_and_kits() {
        let text = faction(&json!([{ "id": "luke", "name": "Luke", "category": "heroes", "kyber": { "kits": ["k"] } }]));
        let parsed = parse_faction(&text, Some("rebels")).unwrap();
        assert_eq!(parsed.item("luke").unwrap().kits(), ["k".to_owned()]);
    }

    #[test]
    fn offers_a_mod_item_only_with_its_mod() {
        let items = json!([
            { "id": "luke", "name": "Luke", "category": "heroes" },
            { "id": "ahsoka", "name": "Ahsoka", "category": "heroes", "requires": "battlefront-plus" }
        ]);
        let parsed = parse_faction(&faction(&items), None).unwrap();
        let ahsoka = parsed.item("ahsoka").unwrap();
        assert_eq!(ahsoka.requires, Some(RequiredMod::BattlefrontPlus));
        assert!(!ahsoka.offered_with(&[]));
        assert!(ahsoka.offered_with(&[RequiredMod::BattlefrontPlus]));
        assert!(parsed.item("luke").unwrap().offered_with(&[]));
    }

    #[test]
    fn rejects_an_unknown_required_mod() {
        let text = faction(&json!([{ "id": "luke", "name": "Luke", "category": "heroes", "requires": "some-mod" }]));
        assert!(parse_faction(&text, None).is_err());
    }

    #[test]
    fn rejects_duplicate_item_ids() {
        let item = json!({ "id": "luke", "name": "Luke", "category": "heroes" });
        let issues = parse_faction(&faction(&json!([item, item])), None).unwrap_err();
        assert_eq!(issues[0].message(), "Duplicate item id \"luke\"");
        assert_eq!(issues[0].path(), "items.1.id");
    }

    #[test]
    fn rejects_a_stem_mismatch() {
        let text = faction(&json!([{ "id": "luke", "name": "Luke", "category": "heroes" }]));
        let issues = parse_faction(&text, Some("empire")).unwrap_err();
        assert_eq!(issues[0].message(), "Faction id \"rebels\" must match file stem \"empire\"");
    }

    #[test]
    fn rejects_an_unknown_category() {
        let text = faction(&json!([{ "id": "luke", "name": "Luke", "category": "starfighters" }]));
        assert!(parse_faction(&text, None).is_err());
    }
}
