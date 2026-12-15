//! The battles IOI alone cannot run: native-maps campaigns play on IOI with no EraLock.

use serde::Deserialize;

use crate::issue::Issue;
use crate::map_catalog::{MapCatalog, MapMode};
use crate::unsupported::{CellFile, Cells};

/// The shipped IOI table.
const SHIPPED: &str = include_str!("../data/ioi-unsupported.json");

/// File shape of `ioi-unsupported.json`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct IoiFile {
    schema_version: u64,
    #[expect(dead_code, reason = "documentation-only field in the file")]
    base: String,
    unsupported: Vec<CellFile>,
}

/// IOI, the base game mod every campaign runs, and the battles it cannot run on its own.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ioi {
    unsupported: Cells,
}

impl Ioi {
    /// Loads the shipped table against `catalog`.
    ///
    /// # Panics
    /// Panics when the embedded file is invalid, which a unit test rules out.
    #[must_use]
    pub fn shipped(catalog: &MapCatalog) -> Self {
        Self::parse(SHIPPED, catalog).expect("shipped ioi-unsupported.json is valid")
    }

    /// Parses a table; every unsupported cell must resolve in `catalog`.
    ///
    /// # Errors
    /// Returns the issues found.
    pub fn parse(text: &str, catalog: &MapCatalog) -> Result<Self, Vec<Issue>> {
        let file: IoiFile = serde_json::from_str(text).map_err(|err| vec![Issue::file(err.to_string())])?;
        let (unsupported, mut issues) = Cells::resolve(&file.unsupported, "unsupported", catalog);
        if file.schema_version != 1 {
            issues.push(Issue::new("schemaVersion", "Expected schemaVersion 1"));
        }
        if issues.is_empty() { Ok(Self { unsupported }) } else { Err(issues) }
    }

    /// True when IOI alone can run the Kyber `(map, mode)`.
    #[must_use]
    pub fn supports(&self, battle: &MapMode) -> bool {
        !self.unsupported.contains(battle)
    }

    /// A mod's unsupported cells plus IOI's, since every mod runs on top of IOI.
    pub(crate) fn add_to(&self, cells: Cells) -> Cells {
        cells.merged_with(&self.unsupported)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The shipped catalog's battle for `map` and `mode`.
    fn battle(catalog: &MapCatalog, map: &str, mode: &str) -> MapMode {
        catalog.resolve(map, mode).unwrap_or_else(|| panic!("{map} / {mode}")).clone()
    }

    #[test]
    fn the_shipped_table_resolves_to_the_tested_kyber_levels() {
        let catalog = MapCatalog::shipped();
        let ioi = Ioi::shipped(&catalog);
        for (map, mode) in [
            ("Levels/MP/Yavin_01/Yavin_01", "Mode9"),
            ("S7_2/Levels/Naboo_03/Naboo_03", "ModeDefend"),
            ("S1/Levels/Crait_01/Crait_01", "PlanetaryMissions"),
            ("Levels/MP/Tatooine_01/Tatooine_01", "Mode1"),
            ("S9/Crait_CS/Crait_CS", "Mode1"),
        ] {
            let found = catalog.by_ids(map, mode).unwrap_or_else(|| panic!("{map} / {mode}"));
            assert!(!ioi.supports(found), "{map} / {mode}");
        }
    }

    #[test]
    fn every_co_op_battle_is_unsupported() {
        let catalog = MapCatalog::shipped();
        let ioi = Ioi::shipped(&catalog);
        let co_op: Vec<&String> = catalog.mode_names().iter().filter(|mode| catalog.is_single_player_only(mode)).collect();
        assert_eq!(co_op.len(), 2, "{co_op:?}");
        for mode in co_op {
            for map in catalog.maps_for(mode) {
                assert!(!ioi.supports(&battle(&catalog, map, mode)), "{map} / {mode}");
            }
        }
    }

    #[test]
    fn a_battle_off_the_table_is_supported() {
        let catalog = MapCatalog::shipped();
        assert!(Ioi::shipped(&catalog).supports(&battle(&catalog, "Yavin 4", "Galactic Assault")));
    }

    #[test]
    fn an_unknown_cell_is_an_issue() {
        let text = r#"{"schemaVersion":1,"base":"IOI","unsupported":[{"map":"Nowhere","gamemode":"Supremacy"}]}"#;
        let issues = Ioi::parse(text, &MapCatalog::shipped()).unwrap_err();
        assert_eq!(issues, vec![Issue::new("unsupported", "Unknown unsupported entry (Nowhere, Supremacy)")]);
    }
}
