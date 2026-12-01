//! Shipped EraLock mods: which faction pair each one serves and the battles it cannot run, its own plus IOI's.

use serde::Deserialize;

use crate::ioi::Ioi;
use crate::issue::Issue;
use crate::map_catalog::{MapCatalog, MapMode};
use crate::unsupported::{CellFile, Cells};

/// The shipped EraLock manifest.
const SHIPPED: &str = include_str!("../data/eralock-manifest.json");

/// File shape of `eralock-manifest.json`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ManifestFile {
    schema_version: u64,
    mods: Vec<ModFile>,
}

/// One manifest row.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ModFile {
    id: String,
    file: String,
    name: String,
    version: String,
    factions: (String, String),
    /// False parks the row: it is still checked, but campaigns cannot pick its matchup and builds leave its file out.
    shipped: bool,
    unsupported: Vec<CellFile>,
}

/// One shipped EraLock mod.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EraLock {
    /// Manifest id.
    pub id: String,
    /// `.fbmod` file name.
    pub file: String,
    /// Mod name as Kyber reports it.
    pub name: String,
    /// Mod version as Kyber reports it.
    pub version: String,
    /// The unordered faction pair it serves.
    pub factions: (String, String),
    /// Its manifest cells merged with IOI's once loaded through [`EraLocks::parse`].
    unsupported: Cells,
}

impl EraLock {
    /// True when this mod, on top of IOI, can run the Kyber `(map, mode)`.
    #[must_use]
    pub fn supports(&self, battle: &MapMode) -> bool {
        !self.unsupported.contains(battle)
    }

    /// This lock running on `ioi`: it also cannot run anything IOI cannot.
    fn on(self, ioi: &Ioi) -> Self {
        Self { unsupported: ioi.add_to(self.unsupported), ..self }
    }

    /// A lock named `name` that cannot run the given `(map, mode)` cells.
    #[cfg(test)]
    pub(crate) fn for_tests(name: &str, unsupported: impl IntoIterator<Item = (String, String)>) -> Self {
        Self {
            id: name.to_lowercase(),
            file: format!("{name}.fbmod"),
            name: name.to_owned(),
            version: "1".to_owned(),
            factions: ("a".to_owned(), "b".to_owned()),
            unsupported: unsupported.into_iter().collect(),
        }
    }
}

/// True when `battle` runs under `era_lock`, or when no EraLock is active.
#[must_use]
pub fn supported(era_lock: Option<&EraLock>, battle: &MapMode) -> bool {
    era_lock.is_none_or(|lock| lock.supports(battle))
}

/// The shipped EraLock mods.
#[derive(Debug, Clone, Default)]
pub struct EraLocks {
    mods: Vec<EraLock>,
}

/// No supported battle remains for a link, its planet fallback, or the galaxy fallback.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{0}")]
pub struct NoSupportedBattle(pub(crate) String);

impl EraLocks {
    /// Loads the shipped manifest against `catalog`, on the shipped IOI table.
    ///
    /// # Panics
    /// Panics when an embedded file is invalid, which a unit test rules out.
    #[must_use]
    pub fn shipped(catalog: &MapCatalog) -> Self {
        Self::parse(SHIPPED, &Ioi::shipped(catalog), catalog).expect("shipped eralock-manifest.json is valid")
    }

    /// Parses a manifest of mods that run on `ioi`; faction pairs must be distinct and every unsupported cell
    /// must resolve. Each mod also cannot run anything `ioi` cannot. Only rows marked `shipped` load; parked rows
    /// are checked and dropped.
    ///
    /// # Errors
    /// Returns the issues found.
    pub fn parse(text: &str, ioi: &Ioi, catalog: &MapCatalog) -> Result<Self, Vec<Issue>> {
        let file: ManifestFile = serde_json::from_str(text).map_err(|err| vec![Issue::file(err.to_string())])?;
        let mut issues = Vec::new();
        if file.schema_version != 1 {
            issues.push(Issue::new("schemaVersion", "Expected schemaVersion 1"));
        }
        let mods = file
            .mods
            .into_iter()
            .enumerate()
            .filter_map(|(index, row)| {
                let shipped = row.shipped;
                let lock = read_mod(row, index, catalog, &mut issues);
                shipped.then(|| lock.on(ioi))
            })
            .collect();
        if issues.is_empty() { Ok(Self { mods }) } else { Err(issues) }
    }

    /// Every shipped EraLock.
    #[must_use]
    pub fn all(&self) -> &[EraLock] {
        &self.mods
    }

    /// The EraLock for an unordered faction pair, if one ships.
    #[must_use]
    pub fn for_matchup(&self, a: &str, b: &str) -> Option<&EraLock> {
        self.mods.iter().find(|lock| {
            let (x, y) = (&lock.factions.0, &lock.factions.1);
            (x == a && y == b) || (x == b && y == a)
        })
    }

    /// True when `(name, version)` is one of the shipped EraLocks.
    #[must_use]
    pub fn is_bundled(&self, name: &str, version: &str) -> bool {
        self.mods.iter().any(|lock| lock.name == name && lock.version == version)
    }

}

/// Converts one manifest row, resolving its unsupported cells.
fn read_mod(row: ModFile, index: usize, catalog: &MapCatalog, issues: &mut Vec<Issue>) -> EraLock {
    if row.factions.0 == row.factions.1 {
        issues.push(Issue::new(format!("mods.{index}.factions"), format!("EraLock mod \"{}\" factions must be distinct", row.id)));
    }
    let (unsupported, cell_issues) = Cells::resolve(&row.unsupported, &format!("mods.{index}.unsupported"), catalog);
    issues.extend(cell_issues);
    EraLock { id: row.id, file: row.file, name: row.name, version: row.version, factions: row.factions, unsupported }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shipped_manifest_matches_pairs_in_either_order() {
        let locks = EraLocks::shipped(&MapCatalog::shipped());
        let first = &locks.all()[0];
        let (a, b) = &first.factions;
        assert_eq!(locks.for_matchup(b, a).map(|lock| &lock.id), Some(&first.id));
        assert!(locks.is_bundled(&first.name, &first.version));
    }

    #[test]
    fn only_rows_marked_shipped_load() {
        let locks = EraLocks::shipped(&MapCatalog::shipped());
        let ids: Vec<&str> = locks.all().iter().map(|lock| lock.id.as_str()).collect();
        assert_eq!(ids, ["eralock-ot", "eralock-prequel", "eralock-sequel", "eralock-rep-emp", "eralock-rep-fo", "eralock-emp-cis"]);
        assert_eq!(locks.for_matchup("galactic-republic", "galactic-empire").map(|lock| lock.id.as_str()), Some("eralock-rep-emp"));
        assert!(locks.for_matchup("rebel-alliance", "galactic-republic").is_none());
    }

    #[test]
    fn every_shipped_lock_also_refuses_what_ioi_cannot_run() {
        let catalog = MapCatalog::shipped();
        let locks = EraLocks::shipped(&catalog);
        let ioi_only = catalog.resolve("Yavin 4", "CO-OP Attack").expect("Yavin 4 CO-OP Attack");
        let neither = catalog.resolve("Hoth", "Galactic Assault").expect("Hoth Galactic Assault");
        for lock in locks.all() {
            assert!(!lock.supports(ioi_only), "{} runs an IOI-unsupported cell", lock.id);
            assert!(lock.supports(neither), "{} refuses a cell on neither list", lock.id);
        }
    }
}
