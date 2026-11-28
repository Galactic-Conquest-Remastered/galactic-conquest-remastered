//! Full Supremacy matches per planet look, used for ship-versus-ship orbit battles.

use std::collections::HashMap;

use serde::Deserialize;

use crate::galaxy::Look;
use crate::issue::Issue;
use crate::map_catalog::{MapCatalog, MapMode};

/// The shipped look-to-Supremacy mapping.
const SHIPPED: &str = include_str!("../data/supremacy-by-type.json");

/// Display name of the mode every entry must resolve under.
const SUPREMACY: &str = "Supremacy";

/// File shape of `supremacy-by-type.json`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SupremacyFile {
    schema_version: u64,
    by_look: HashMap<Look, Vec<String>>,
    playable: Vec<String>,
}

/// Playable full Supremacy battles, per planet look and overall.
#[derive(Debug, Clone)]
pub struct Supremacy {
    by_look: HashMap<Look, Vec<MapMode>>,
    playable: Vec<MapMode>,
}

impl Supremacy {
    /// Loads the shipped mapping against `catalog`.
    ///
    /// # Panics
    /// Panics when the embedded file is invalid, which a unit test rules out.
    #[must_use]
    pub fn shipped(catalog: &MapCatalog) -> Self {
        Self::parse(SHIPPED, catalog).expect("shipped supremacy-by-type.json is valid")
    }

    /// Parses a mapping; every look needs at least one battle and every name must be a Supremacy map.
    ///
    /// # Errors
    /// Returns the issues found.
    pub fn parse(text: &str, catalog: &MapCatalog) -> Result<Self, Vec<Issue>> {
        let file: SupremacyFile = serde_json::from_str(text).map_err(|err| vec![Issue::file(err.to_string())])?;
        let mut issues = Vec::new();
        if file.schema_version != 1 {
            issues.push(Issue::new("schemaVersion", "Expected schemaVersion 1"));
        }
        let mut resolve = |names: &[String], path: &str| -> Vec<MapMode> {
            names
                .iter()
                .filter_map(|name| {
                    let hit = catalog.resolve(name, SUPREMACY).cloned();
                    if hit.is_none() {
                        issues.push(Issue::new(path, format!("Unknown Supremacy map \"{name}\" in supremacy-by-type.json")));
                    }
                    hit
                })
                .collect()
        };
        let mut by_look = HashMap::new();
        for look in Look::ALL {
            let names = file.by_look.get(&look).map_or(&[][..], Vec::as_slice);
            let resolved = resolve(names, &format!("byLook.{look:?}"));
            by_look.insert(look, resolved);
        }
        let playable = resolve(&file.playable, "playable");
        for look in Look::ALL.into_iter().filter(|look| by_look[look].is_empty()) {
            issues.push(Issue::new("byLook", format!("Missing Supremacy mapping for planet look \"{look:?}\"")));
        }
        if playable.is_empty() {
            issues.push(Issue::new("playable", "Needs at least one playable Supremacy map"));
        }
        if issues.is_empty() { Ok(Self { by_look, playable }) } else { Err(issues) }
    }

    /// Supremacy battles matching a planet look.
    #[must_use]
    pub fn for_look(&self, look: Look) -> &[MapMode] {
        self.by_look.get(&look).map_or(&[], Vec::as_slice)
    }

    /// Every playable Supremacy battle.
    #[must_use]
    pub fn playable(&self) -> &[MapMode] {
        &self.playable
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shipped_mapping_covers_every_look() {
        let supremacy = Supremacy::shipped(&MapCatalog::shipped());
        assert!(Look::ALL.iter().all(|look| !supremacy.for_look(*look).is_empty()));
        assert!(supremacy.playable().iter().all(|battle| battle.mode == "Mode1"));
    }
}
