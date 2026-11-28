//! Battles a mod or the base game cannot run, read from plain-English `(map, gamemode)` cells.

use std::collections::HashSet;

use serde::Deserialize;

use crate::issue::Issue;
use crate::map_catalog::{MapCatalog, MapMode};

/// One unsupported `(map, gamemode)` cell in plain English.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct CellFile {
    map: String,
    gamemode: String,
    #[serde(default)]
    #[expect(dead_code, reason = "documentation-only field in the file")]
    reason: Option<String>,
}

/// A set of Kyber `(map, mode)` battles that cannot run.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Cells(HashSet<(String, String)>);

impl Cells {
    /// Resolves `cells` against `catalog`; each cell that does not resolve is an issue at `path`.
    pub(crate) fn resolve(cells: &[CellFile], path: &str, catalog: &MapCatalog) -> (Self, Vec<Issue>) {
        let mut found = HashSet::new();
        let mut issues = Vec::new();
        for cell in cells {
            match catalog.resolve(&cell.map, &cell.gamemode) {
                Some(hit) => {
                    found.insert((hit.map.clone(), hit.mode.clone()));
                }
                None => issues.push(Issue::new(path, format!("Unknown unsupported entry ({}, {})", cell.map, cell.gamemode))),
            }
        }
        (Self(found), issues)
    }

    /// True when `battle` is one of the cells.
    pub(crate) fn contains(&self, battle: &MapMode) -> bool {
        self.0.contains(&(battle.map.clone(), battle.mode.clone()))
    }

    /// These cells plus every cell of `other`.
    pub(crate) fn merged_with(mut self, other: &Cells) -> Self {
        self.0.extend(other.0.iter().cloned());
        self
    }
}

impl FromIterator<(String, String)> for Cells {
    /// Collects Kyber `(map, mode)` id pairs.
    fn from_iter<I: IntoIterator<Item = (String, String)>>(pairs: I) -> Self {
        Self(pairs.into_iter().collect())
    }
}
