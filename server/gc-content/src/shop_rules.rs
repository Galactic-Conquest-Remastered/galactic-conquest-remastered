//! Shared shop rules: the shop's category tabs and the tiered upgrades every faction buys.

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::issue::Issue;
use crate::slug::Slug;

/// The only shop rules schema version.
const SCHEMA_VERSION: u64 = 1;

/// One shop category tab.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Category {
    /// Category id referenced by items.
    pub id: String,
    /// Tab label.
    pub label: String,
}

/// One rung of a tiered upgrade.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rung {
    /// Rung label.
    pub label: String,
    /// Optional display color.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Native Battlefront rank this rung grants (star-unlocks only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unlock_rank: Option<u32>,
}

/// A tiered upgrade bought one rung at a time.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Upgrade {
    /// Upgrade id, e.g. `gun-tier`.
    pub id: Slug,
    /// Display name.
    pub name: String,
    /// Category id; must be listed in the rules' categories.
    pub category: String,
    /// Rungs in purchase order; rung 0 is the free starting rung.
    pub tiers: Vec<Rung>,
    /// Optional label prefix shown before rung labels.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label_prefix: Option<String>,
}

/// Validated shop rules.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShopRules {
    /// Category tabs in display order.
    pub categories: Vec<Category>,
    /// Tiered upgrades shared by every faction.
    pub tiered: Vec<Upgrade>,
}

/// File shape of `shop-rules.json`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShopRulesFile {
    schema_version: u64,
    #[serde(flatten)]
    rules: ShopRules,
}

impl ShopRules {
    /// Looks up a tiered upgrade by id.
    #[must_use]
    pub fn upgrade(&self, id: &str) -> Option<&Upgrade> {
        self.tiered.iter().find(|upgrade| upgrade.id.as_str() == id)
    }
}

/// Parses and validates `shop-rules.json`.
///
/// # Errors
/// Returns the issues found: shape errors, duplicate ids, empty ladders, or unknown categories.
/// Upgrades whose rung labels the battle plan reads as numbers (gun tier and attachment tier).
const NUMERIC_LABELS: [&str; 2] = ["gun-tier", "gun-attachments"];

pub fn parse_shop_rules(text: &str) -> Result<ShopRules, Vec<Issue>> {
    let file: ShopRulesFile = serde_json::from_str(text).map_err(|err| vec![Issue::file(err.to_string())])?;
    let rules = file.rules;
    let mut issues = Vec::new();
    if file.schema_version != SCHEMA_VERSION {
        issues.push(Issue::new("schemaVersion", format!("Expected schemaVersion {SCHEMA_VERSION}")));
    }
    if rules.categories.is_empty() {
        issues.push(Issue::new("categories", "Shop rules need at least one category"));
    }
    let mut categories = HashSet::new();
    for (index, category) in rules.categories.iter().enumerate() {
        if !categories.insert(category.id.as_str()) {
            issues.push(Issue::new(format!("categories.{index}.id"), format!("Duplicate category id \"{}\"", category.id)));
        }
    }
    let mut upgrades = HashSet::new();
    for (index, upgrade) in rules.tiered.iter().enumerate() {
        if !upgrades.insert(upgrade.id.as_str()) {
            issues.push(Issue::new(format!("tiered.{index}.id"), format!("Duplicate tiered item id \"{}\"", upgrade.id)));
        }
        if !categories.contains(upgrade.category.as_str()) {
            issues.push(Issue::new(
                format!("tiered.{index}.category"),
                format!("Tiered item category \"{}\" is not listed in categories", upgrade.category),
            ));
        }
        if upgrade.tiers.is_empty() {
            issues.push(Issue::new(format!("tiered.{index}.tiers"), "A tiered item needs at least one rung"));
        }
        if NUMERIC_LABELS.contains(&upgrade.id.as_str()) {
            for (rung, tier) in upgrade.tiers.iter().enumerate() {
                if tier.label.trim().parse::<u32>().is_err() {
                    issues.push(Issue::new(
                        format!("tiered.{index}.tiers.{rung}.label"),
                        format!("\"{}\" rung labels must be numbers; \"{}\" would revoke every unlock", upgrade.id, tier.label),
                    ));
                }
            }
        }
    }
    if issues.is_empty() { Ok(rules) } else { Err(issues) }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn rejects_tiered_items_in_unknown_categories() {
        let text = json!({
            "schemaVersion": 1,
            "categories": [{ "id": "upgrades", "label": "Upgrades" }],
            "tiered": [{ "id": "gun-tier", "name": "Gun", "category": "nope", "tiers": [{ "label": "0" }] }]
        })
        .to_string();
        let issues = parse_shop_rules(&text).unwrap_err();
        assert_eq!(issues[0].message(), "Tiered item category \"nope\" is not listed in categories");
    }
}
