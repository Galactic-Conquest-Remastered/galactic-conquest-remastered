//! Host balance patches: deep-merges a partial gameplay object onto a balance, or replaces it wholesale.

use serde_json::{Map, Value};

use super::Balance;
use crate::issue::{Issue, join};

/// Top-level keys a full imported gameplay file carries; a blob with all of them replaces instead of merging.
const ROOT_KEYS: [&str; 15] = [
    "scale",
    "rounding",
    "winReward",
    "lossReward",
    "startingUnits",
    "categoryDefaults",
    "itemCosts",
    "shipCost",
    "tiers",
    "modes",
    "packScaling",
    "loadout",
    "turnSeconds",
    "maxShips",
    "elections",
];

/// Keys whose objects merge one level deep.
const SHALLOW_KEYS: [&str; 6] = ["rounding", "categoryDefaults", "unlockCategoryDefaults", "modes", "elections", "tiers"];

/// A gameplay patch or file that does not produce a valid balance.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("invalid gameplay settings: {}", join(.0))]
pub struct PatchError(pub Vec<Issue>);

impl Balance {
    /// Reads the `gameplay` value of campaign settings: absent or `null` is the shipped balance, a full
    /// file replaces it, and a partial object patches it.
    ///
    /// # Errors
    /// Returns [`PatchError`] when the result is not a valid balance.
    pub fn from_settings(value: Option<&Value>) -> Result<Balance, PatchError> {
        Balance::shipped().patched(value.unwrap_or(&Value::Null))
    }

    /// Applies a host patch: `null` keeps this balance, a full file replaces it, an object deep-merges.
    ///
    /// In a merge, `null` inside `itemCosts`, `unlockCosts`, overrides, and override fields deletes that key.
    ///
    /// # Errors
    /// Returns [`PatchError`] when the result is not a valid balance.
    pub fn patched(&self, patch: &Value) -> Result<Balance, PatchError> {
        let merged = match patch {
            Value::Null => return Ok(self.clone()),
            Value::Object(object) if !is_full(object) => merge(self, object),
            other => other.clone(),
        };
        parse(merged)
    }
}

/// True when a blob carries every root key of a full gameplay file.
fn is_full(object: &Map<String, Value>) -> bool {
    ROOT_KEYS.iter().all(|key| object.contains_key(*key))
}

/// Deserializes a merged value and range-checks it.
fn parse(value: Value) -> Result<Balance, PatchError> {
    let balance: Balance = serde_json::from_value(value).map_err(|err| PatchError(vec![Issue::file(err.to_string())]))?;
    let issues = balance.check();
    if issues.is_empty() { Ok(balance) } else { Err(PatchError(issues)) }
}

/// Merges a partial patch onto the current balance as JSON.
fn merge(current: &Balance, patch: &Map<String, Value>) -> Value {
    let mut next = match serde_json::to_value(current) {
        Ok(Value::Object(object)) => object,
        _ => Map::new(),
    };
    for (key, value) in patch {
        let slot = next.entry(key.clone()).or_insert(Value::Null);
        match (key.as_str(), value) {
            (key, Value::Object(fields)) if SHALLOW_KEYS.contains(&key) => shallow_merge(slot, fields),
            (key, _) if SHALLOW_KEYS.contains(&key) => {}
            ("itemCosts" | "unlockCosts", Value::Object(fields)) => merge_numbers(slot, fields),
            ("factionDefaults" | "matchupOverrides", Value::Object(entries)) => merge_overrides(slot, entries),
            ("modCosts", Value::Object(mods)) => merge_mod_costs(slot, mods),
            ("loadout", Value::Object(sides)) => merge_loadout(slot, sides),
            ("packScaling", Value::Object(fields)) => merge_pack_scaling(slot, fields),
            _ => *slot = value.clone(),
        }
    }
    Value::Object(next)
}

/// The object inside `slot`, replacing any non-object value with an empty one.
fn object_mut(slot: &mut Value) -> &mut Map<String, Value> {
    if !slot.is_object() {
        *slot = Value::Object(Map::new());
    }
    slot.as_object_mut().expect("slot was just made an object")
}

/// Overwrites one level of fields.
fn shallow_merge(slot: &mut Value, fields: &Map<String, Value>) {
    let target = object_mut(slot);
    for (field, value) in fields {
        target.insert(field.clone(), value.clone());
    }
}

/// Merges a record of numbers: `null` deletes a key, a number sets it, anything else is ignored.
fn merge_numbers(slot: &mut Value, fields: &Map<String, Value>) {
    let target = object_mut(slot);
    for (key, value) in fields {
        match value {
            Value::Null => {
                target.remove(key);
            }
            Value::Number(_) => {
                target.insert(key.clone(), value.clone());
            }
            _ => {}
        }
    }
}

/// Merges per-mod price tables: `null` deletes a mod's table, and its `itemCosts` and `unlockCosts` merge like the flat
/// ones.
fn merge_mod_costs(slot: &mut Value, mods: &Map<String, Value>) {
    let target = object_mut(slot);
    for (id, raw) in mods {
        match raw {
            Value::Null => {
                target.remove(id);
            }
            Value::Object(tables) => {
                let entry = object_mut(target.entry(id.clone()).or_insert_with(|| Value::Object(Map::new())));
                for (table, fields) in tables {
                    if let ("itemCosts" | "unlockCosts", Value::Object(fields)) = (table.as_str(), fields) {
                        merge_numbers(entry.entry(table.clone()).or_insert(Value::Null), fields);
                    }
                }
            }
            _ => {}
        }
    }
}

/// Merges faction-default or matchup override entries; `null` deletes an entry or a field.
fn merge_overrides(slot: &mut Value, entries: &Map<String, Value>) {
    let target = object_mut(slot);
    for (selector, raw) in entries {
        match raw {
            Value::Null => {
                target.remove(selector);
            }
            Value::Object(fields) => {
                let entry = target.entry(selector.clone()).or_insert_with(|| Value::Object(Map::new()));
                merge_override_fields(entry, fields);
            }
            _ => {}
        }
    }
}

/// Merges the fields of one override entry.
fn merge_override_fields(entry: &mut Value, fields: &Map<String, Value>) {
    let target = object_mut(entry);
    for (field, value) in fields {
        match (field.as_str(), value) {
            (_, Value::Null) => {
                target.remove(field);
            }
            ("categoryDefaults" | "itemCosts" | "unlockCategoryDefaults" | "unlockCosts", Value::Object(inner)) => {
                merge_numbers(target.entry(field.clone()).or_insert(Value::Null), inner);
            }
            ("tiers", Value::Object(inner)) => {
                let tiers = object_mut(target.entry(field.clone()).or_insert(Value::Null));
                for (tier, ladder) in inner {
                    if ladder.is_null() {
                        tiers.remove(tier);
                    } else {
                        tiers.insert(tier.clone(), ladder.clone());
                    }
                }
            }
            _ => {
                target.insert(field.clone(), value.clone());
            }
        }
    }
}

/// Merges per-side loadouts: `counts` merge, `unlocked` (strings only) replaces, scalars overwrite.
fn merge_loadout(slot: &mut Value, sides: &Map<String, Value>) {
    let target = object_mut(slot);
    for side in ["a", "b"] {
        let Some(Value::Object(row)) = sides.get(side) else { continue };
        let current = object_mut(target.entry(side.to_owned()).or_insert(Value::Null));
        for (field, value) in row {
            match (field.as_str(), value) {
                ("counts", Value::Object(counts)) => shallow_merge(current.entry("counts").or_insert(Value::Null), counts),
                ("unlocked", Value::Array(items)) => {
                    let strings = items.iter().filter(|item| item.is_string()).cloned().collect();
                    current.insert(field.clone(), Value::Array(strings));
                }
                ("counts" | "unlocked", _) => {}
                _ => {
                    current.insert(field.clone(), value.clone());
                }
            }
        }
    }
}

/// Merges pack scaling: each object (`reinforcements`, `vehicles`, `bots`) merges its own fields; a retired `tiers` list is dropped.
fn merge_pack_scaling(slot: &mut Value, fields: &Map<String, Value>) {
    let target = object_mut(slot);
    target.remove("tiers");
    for (field, value) in fields {
        match (field.as_str(), value) {
            ("tiers", _) => {}
            (_, Value::Object(formula)) => shallow_merge(target.entry(field.clone()).or_insert(Value::Null), formula),
            _ => {
                target.insert(field.clone(), value.clone());
            }
        }
    }
}
