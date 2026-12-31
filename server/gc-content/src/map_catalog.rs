//! Plain-English map and game mode names mapped to Kyber's Frostbite level paths and mode ids.

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};

/// Heroes Versus Villains and Hero Showdown, the modes that field only heroes. Battles in them carry no hero
/// limits, as the game's hero pick screen does not honor them.
pub const HERO_ONLY_MODES: [&str; 2] = ["HeroesVersusVillains", "Mode6"];

/// The shipped catalog, ported from Kyber Launcher's `maps.dart` and `modes.dart`.
const SHIPPED: &str = include_str!("../data/map-catalog.json");

/// One concrete battle: a Kyber level and mode, with their display names.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MapMode {
    /// Frostbite level path, e.g. `Levels/MP/DeathStar02_01/DeathStar02_01`.
    pub map: String,
    /// Kyber mode id, e.g. `PlanetaryBattles`.
    pub mode: String,
    /// Canonical map display name for this mode.
    pub map_name: String,
    /// Canonical mode display name.
    pub mode_name: String,
}

/// File shape of `map-catalog.json`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CatalogFile {
    levels: BTreeMap<String, String>,
    aliases: BTreeMap<String, Vec<String>>,
    modes: Vec<ModeFile>,
}

/// One mode row in `map-catalog.json`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModeFile {
    mode: String,
    name: String,
    /// The mode's vanilla player count, from Kyber Launcher `modes.dart`.
    max_players: u32,
    maps: Vec<String>,
    #[serde(default)]
    overrides: BTreeMap<String, String>,
    /// CO-OP: playable only in singleplayer campaigns.
    #[serde(default)]
    single_player_only: bool,
}

/// Resolves plain-English `(map, mode)` names to Kyber ids and back.
#[derive(Debug, Clone)]
pub struct MapCatalog {
    mode_names: Vec<String>,
    maps_by_mode: HashMap<String, Vec<String>>,
    by_names: HashMap<(String, String), MapMode>,
    by_ids: HashMap<(String, String), MapMode>,
    aliases: HashMap<String, Vec<String>>,
    /// Kyber ids and normalized names of the singleplayer-only modes.
    single_player_only: HashSet<String>,
    /// Vanilla player count by Kyber mode id.
    max_players: HashMap<String, u32>,
}

impl MapCatalog {
    /// Loads the catalog shipped with the crate.
    ///
    /// # Panics
    /// Panics when the embedded data file is malformed, which a unit test rules out.
    #[must_use]
    pub fn shipped() -> Self {
        Self::from_json(SHIPPED).expect("shipped map-catalog.json is valid")
    }

    /// Parses a catalog in the `map-catalog.json` shape.
    ///
    /// # Errors
    /// Returns the JSON error when the text is not a valid catalog.
    pub fn from_json(text: &str) -> Result<Self, serde_json::Error> {
        let file: CatalogFile = serde_json::from_str(text)?;
        Ok(Self::index(file))
    }

    /// Builds the lookup tables from the parsed file.
    fn index(file: CatalogFile) -> Self {
        let mut catalog = Self {
            mode_names: Vec::new(),
            maps_by_mode: HashMap::new(),
            by_names: HashMap::new(),
            by_ids: HashMap::new(),
            aliases: file.aliases.into_iter().map(|(key, names)| (normalize(&key), names)).collect(),
            single_player_only: HashSet::new(),
            max_players: HashMap::new(),
        };
        for mode in file.modes {
            catalog.add_mode(mode, &file.levels);
        }
        catalog
    }

    /// Indexes every level of one mode that has a display name.
    fn add_mode(&mut self, mode: ModeFile, levels: &BTreeMap<String, String>) {
        let mode_key = normalize(&mode.name);
        if mode.single_player_only {
            self.single_player_only.insert(mode.mode.clone());
            self.single_player_only.insert(mode_key.clone());
        }
        self.max_players.insert(mode.mode.clone(), mode.max_players);
        let mut map_names = Vec::new();
        for level in &mode.maps {
            let Some(map_name) = mode.overrides.get(level).or_else(|| levels.get(level)) else { continue };
            let pair = MapMode {
                map: level.clone(),
                mode: mode.mode.clone(),
                map_name: map_name.clone(),
                mode_name: mode.name.clone(),
            };
            self.by_names.insert((mode_key.clone(), normalize(map_name)), pair.clone());
            self.by_ids.insert((mode.mode.clone(), level.clone()), pair);
            map_names.push(map_name.clone());
        }
        self.maps_by_mode.insert(mode_key, map_names);
        self.mode_names.push(mode.name);
    }

    /// Canonical mode display name for a case- and space-insensitive `mode` name.
    #[must_use]
    pub fn mode_name(&self, mode: &str) -> Option<&str> {
        let key = normalize(mode);
        self.mode_names.iter().find(|name| normalize(name) == key).map(String::as_str)
    }

    /// True when a Kyber mode id (`Mode9`) or mode name (`CO-OP Attack`) is singleplayer only.
    #[must_use]
    pub fn is_single_player_only(&self, mode: &str) -> bool {
        self.single_player_only.contains(mode) || self.single_player_only.contains(&normalize(mode))
    }

    /// The vanilla player count of a Kyber mode id (`Mode1` is 40), or `None` for an unknown mode.
    #[must_use]
    pub fn max_players(&self, mode: &str) -> Option<u32> {
        self.max_players.get(mode).copied()
    }

    /// Canonical mode display names in catalog order.
    #[must_use]
    pub fn mode_names(&self) -> &[String] {
        &self.mode_names
    }

    /// Map display names playable in one mode, or empty for an unknown mode.
    #[must_use]
    pub fn maps_for(&self, mode: &str) -> &[String] {
        self.maps_by_mode.get(&normalize(mode)).map_or(&[], Vec::as_slice)
    }

    /// Resolves plain-English map and mode names, trying map aliases after an exact match.
    #[must_use]
    pub fn resolve(&self, map: &str, mode: &str) -> Option<&MapMode> {
        let mode_key = normalize(self.mode_name(mode)?);
        let map_key = normalize(map);
        if let Some(hit) = self.by_names.get(&(mode_key.clone(), map_key.clone())) {
            return Some(hit);
        }
        self.aliases
            .get(&map_key)?
            .iter()
            .find_map(|candidate| self.by_names.get(&(mode_key.clone(), normalize(candidate))))
    }

    /// Looks up Kyber `(map, mode)` ids and returns their display names.
    #[must_use]
    pub fn by_ids(&self, map: &str, mode: &str) -> Option<&MapMode> {
        self.by_ids.get(&(mode.to_owned(), map.to_owned()))
    }

    /// Resolves plain-English names or explains why they do not resolve.
    ///
    /// # Errors
    /// Returns a message naming the unknown mode, or the map not valid for a known mode.
    pub fn resolve_or_explain(&self, map: &str, mode: &str) -> Result<MapMode, String> {
        if let Some(hit) = self.resolve(map, mode) {
            return Ok(hit.clone());
        }
        Err(match self.mode_name(mode) {
            Some(known) => format!("Map \"{map}\" is not valid for \"{known}\""),
            None => format!("Unknown gamemode \"{mode}\""),
        })
    }
}

/// Trims, lowercases, and collapses runs of whitespace to one space.
fn normalize(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shipped_catalog_parses() {
        assert_eq!(MapCatalog::shipped().mode_names().len(), 13);
    }

    #[test]
    fn only_vanilla_modes_are_shipped() {
        let catalog = MapCatalog::shipped();
        for mode in ["Supremacy Ground", "Supremacy Space"] {
            assert_eq!(catalog.mode_name(mode), None, "{mode}");
        }
        assert_eq!(catalog.by_ids("S9_3/Scarif/Levels/MP/Scarif_02/Scarif_02", "ModeGcGround"), None);
    }

    #[test]
    fn modes_carry_their_kyber_player_counts() {
        let catalog = MapCatalog::shipped();
        assert_eq!(catalog.max_players("Mode1"), Some(40));
        assert_eq!(catalog.max_players("PlanetaryMissions"), Some(16));
        assert_eq!(catalog.max_players("HeroesVersusVillains"), Some(8));
        assert_eq!(catalog.max_players("Nope"), None);
    }

    #[test]
    fn resolves_names_case_and_space_insensitively() {
        let catalog = MapCatalog::shipped();
        let hit = catalog.resolve("  death   STAR ii ", "galactic assault").unwrap();
        assert_eq!(hit.map, "Levels/MP/DeathStar02_01/DeathStar02_01");
        assert_eq!(hit.mode, "PlanetaryBattles");
        assert_eq!(hit.mode_name, "Galactic Assault");
    }

    #[test]
    fn resolves_map_aliases_after_exact_names() {
        let catalog = MapCatalog::shipped();
        let hit = catalog.resolve("venator", "CO-OP Attack").unwrap();
        assert_eq!(hit.map_name, "Republic Venator");
        assert_eq!(hit.mode, "Mode9");
    }

    #[test]
    fn round_trips_ids_to_names() {
        let catalog = MapCatalog::shipped();
        let hit = catalog.resolve("Tatooine", "Galactic Assault").unwrap().clone();
        assert_eq!(catalog.by_ids(&hit.map, &hit.mode), Some(&hit));
    }

    #[test]
    fn explains_unknown_mode_and_wrong_map() {
        let catalog = MapCatalog::shipped();
        assert_eq!(catalog.resolve_or_explain("Tatooine", "Nope").unwrap_err(), "Unknown gamemode \"Nope\"");
        assert_eq!(
            catalog.resolve_or_explain("Nowhere", "galactic assault").unwrap_err(),
            "Map \"Nowhere\" is not valid for \"Galactic Assault\""
        );
    }
}
