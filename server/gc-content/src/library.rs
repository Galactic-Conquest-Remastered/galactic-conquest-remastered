//! The loaded content library: built-in and user galaxies and factions plus the shipped catalogs.

use std::collections::BTreeMap;

use crate::balance::Balance;
use crate::era_lock::EraLocks;
use crate::faction::{Faction, parse_faction};
use crate::galaxy::{Galaxy, parse_galaxy};
use crate::issue::{Issue, join};
use crate::kits::KitRules;
use crate::map_catalog::MapCatalog;
use crate::shop_rules::{ShopRules, parse_shop_rules};
use crate::native_worlds::NativeWorlds;
use crate::supremacy::Supremacy;
use crate::unlocks::{UnlockTiers, WeaponTiers, parse_unlock_tiers, parse_weapon_tiers};

/// File suffix of galaxy files.
const GALAXY_SUFFIX: &str = ".galaxy.json";
/// File suffix of faction files.
const FACTION_SUFFIX: &str = ".faction.json";

/// Where a galaxy or faction came from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    /// Shipped with the server.
    Builtin,
    /// Added by the host.
    User,
}

/// One file handed to the loader: its name (no directory) and its text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextFile {
    /// File name such as `classic.galaxy.json`.
    pub name: String,
    /// File contents.
    pub text: String,
}

/// Every file the library loads; the caller reads them from disk or memory.
#[derive(Debug, Clone, Default)]
pub struct ContentFiles {
    /// Built-in directory listing of galaxies; any invalid one fails the load.
    pub builtin_galaxies: Vec<TextFile>,
    /// Host galaxies; invalid ones are skipped and reported.
    pub user_galaxies: Vec<TextFile>,
    /// Built-in factions; any invalid one fails the load.
    pub builtin_factions: Vec<TextFile>,
    /// Host factions; invalid or colliding ones are skipped and reported.
    pub user_factions: Vec<TextFile>,
    /// `shop-rules.json`.
    pub shop_rules: String,
    /// `weapon-tiers.json`.
    pub weapon_tiers: String,
    /// `unlock-tiers.json`.
    pub unlock_tiers: String,
}

/// A user file that was skipped, with the reasons.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Skipped {
    /// File name.
    pub file: String,
    /// What was wrong.
    pub issues: Vec<Issue>,
}

/// A built-in file is invalid, so the server cannot start.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("invalid built-in {file}: {}", join(.issues))]
pub struct ContentError {
    /// File name.
    pub file: String,
    /// What was wrong.
    pub issues: Vec<Issue>,
}

/// Names a built-in file's parse failure.
fn builtin<T>(file: &str, found: Result<T, Vec<Issue>>) -> Result<T, ContentError> {
    found.map_err(|issues| ContentError { file: file.to_owned(), issues })
}

/// A loaded definition and where it came from.
#[derive(Debug, Clone)]
pub struct Entry<T> {
    /// The definition.
    pub value: T,
    /// Built-in or user.
    pub source: Source,
}

/// Everything a campaign can be built from.
#[derive(Debug, Clone)]
pub struct Content {
    kits: KitRules,
    maps: MapCatalog,
    supremacy: Supremacy,
    era_locks: EraLocks,
    native_worlds: NativeWorlds,
    balance: Balance,
    shop_rules: ShopRules,
    weapon_tiers: WeaponTiers,
    unlock_tiers: UnlockTiers,
    galaxies: BTreeMap<String, Entry<Galaxy>>,
    factions: BTreeMap<String, Entry<Faction>>,
    skipped: Vec<Skipped>,
}

impl Content {
    /// Loads every file; user galaxies with a built-in id replace it, user factions may not collide.
    ///
    /// # Errors
    /// Returns [`ContentError`] when any built-in file is invalid.
    pub fn load(files: &ContentFiles) -> Result<Content, ContentError> {
        let maps = MapCatalog::shipped();
        let shop_rules = builtin("shop-rules.json", parse_shop_rules(&files.shop_rules))?;
        let mut content = Content {
            kits: KitRules::shipped(),
            supremacy: Supremacy::shipped(&maps),
            era_locks: EraLocks::shipped(&maps),
            native_worlds: NativeWorlds::shipped(&maps),
            balance: Balance::shipped(),
            weapon_tiers: builtin("weapon-tiers.json", parse_weapon_tiers(&files.weapon_tiers))?,
            unlock_tiers: builtin("unlock-tiers.json", parse_unlock_tiers(&files.unlock_tiers))?,
            shop_rules,
            maps,
            galaxies: BTreeMap::new(),
            factions: BTreeMap::new(),
            skipped: Vec::new(),
        };
        let ladder_issues = content.check_ladders(&content.balance);
        if !ladder_issues.is_empty() {
            return Err(ContentError { file: "default.gameplay.json".to_owned(), issues: ladder_issues });
        }
        content.load_galaxies(&files.builtin_galaxies, Source::Builtin)?;
        content.load_galaxies(&files.user_galaxies, Source::User)?;
        content.load_factions(&files.builtin_factions, Source::Builtin)?;
        content.load_factions(&files.user_factions, Source::User)?;
        Ok(content)
    }

    /// Parses galaxy files of one source into the library.
    fn load_galaxies(&mut self, files: &[TextFile], source: Source) -> Result<(), ContentError> {
        for file in files {
            let Some(stem) = file.name.strip_suffix(GALAXY_SUFFIX) else { continue };
            match parse_galaxy(&file.text, Some(stem), &self.maps) {
                Ok(galaxy) => {
                    self.galaxies.insert(galaxy.id().to_string(), Entry { value: galaxy, source });
                }
                Err(issues) => self.reject(file, issues, source)?,
            }
        }
        Ok(())
    }

    /// Parses faction files of one source into the library; a user id may not shadow a built-in one.
    fn load_factions(&mut self, files: &[TextFile], source: Source) -> Result<(), ContentError> {
        for file in files {
            let Some(stem) = file.name.strip_suffix(FACTION_SUFFIX) else { continue };
            match parse_faction(&file.text, Some(stem)) {
                Ok(faction) if source == Source::User && self.factions.contains_key(faction.id.as_str()) => {
                    let message = format!("User faction id \"{}\" collides with a built-in faction", faction.id);
                    self.reject(file, vec![Issue::new("id", message)], source)?;
                }
                Ok(faction) => {
                    self.factions.insert(faction.id.to_string(), Entry { value: faction, source });
                }
                Err(issues) => self.reject(file, issues, source)?,
            }
        }
        Ok(())
    }

    /// Fails the load for a built-in file, or records a skipped user file.
    fn reject(&mut self, file: &TextFile, issues: Vec<Issue>, source: Source) -> Result<(), ContentError> {
        match source {
            Source::Builtin => Err(ContentError { file: file.name.clone(), issues }),
            Source::User => {
                self.skipped.push(Skipped { file: file.name.clone(), issues });
                Ok(())
            }
        }
    }

    /// Issues when a balance's upgrade ladders do not have one price per shop rung.
    #[must_use]
    pub fn check_ladders(&self, balance: &Balance) -> Vec<Issue> {
        let ladders = balance.tiers.ladders().into_iter().map(|(id, ladder)| (id.to_owned(), ladder.len(), "tiers".to_owned()));
        let overrides = balance.faction_defaults.iter().chain(&balance.matchup_overrides).flat_map(|(key, layer)| {
            layer.tiers.iter().flat_map(move |tiers| {
                ["gun-tier", "gun-attachments", "star-level", "star-unlocks"]
                    .into_iter()
                    .filter_map(move |id| tiers.ladder(id).map(|ladder| (id.to_owned(), ladder.len(), format!("overrides.{key}"))))
            })
        });
        ladders
            .chain(overrides)
            .filter_map(|(id, len, path)| {
                let Some(upgrade) = self.shop_rules.upgrade(&id) else {
                    return Some(Issue::new(format!("{path}.{id}"), format!("Gameplay config \"{id}\" has no upgrade in shop-rules.json")));
                };
                let rungs = upgrade.tiers.len();
                (rungs != len).then(|| {
                    Issue::new(format!("{path}.{id}"), format!("Gameplay config \"{id}\" has {len} rungs; shop-rules.json has {rungs}"))
                })
            })
            .collect()
    }

    /// Kits outside any faction.
    #[must_use]
    pub fn kit_rules(&self) -> &KitRules {
        &self.kits
    }

    /// The map and mode catalog.
    #[must_use]
    pub fn maps(&self) -> &MapCatalog {
        &self.maps
    }

    /// The look-to-Supremacy mapping.
    #[must_use]
    pub fn supremacy(&self) -> &Supremacy {
        &self.supremacy
    }

    /// The shipped EraLock mods.
    #[must_use]
    pub fn era_locks(&self) -> &EraLocks {
        &self.era_locks
    }

    /// Battlefront worlds by era and planet type, for native-maps campaigns.
    #[must_use]
    pub fn native_worlds(&self) -> &NativeWorlds {
        &self.native_worlds
    }

    /// The shipped balance.
    #[must_use]
    pub fn balance(&self) -> &Balance {
        &self.balance
    }

    /// The shared shop rules.
    #[must_use]
    pub fn shop_rules(&self) -> &ShopRules {
        &self.shop_rules
    }

    /// Per-class gun ladders.
    #[must_use]
    pub fn weapon_tiers(&self) -> &WeaponTiers {
        &self.weapon_tiers
    }

    /// Star cards and attachments.
    #[must_use]
    pub fn unlock_tiers(&self) -> &UnlockTiers {
        &self.unlock_tiers
    }

    /// A galaxy by id.
    #[must_use]
    pub fn galaxy(&self, id: &str) -> Option<&Galaxy> {
        self.galaxies.get(id).map(|entry| &entry.value)
    }

    /// Every galaxy, sorted by id.
    pub fn galaxies(&self) -> impl Iterator<Item = &Entry<Galaxy>> {
        self.galaxies.values()
    }

    /// A faction by id.
    #[must_use]
    pub fn faction(&self, id: &str) -> Option<&Faction> {
        self.factions.get(id).map(|entry| &entry.value)
    }

    /// Every faction, sorted by id.
    pub fn factions(&self) -> impl Iterator<Item = &Entry<Faction>> {
        self.factions.values()
    }

    /// User files that were skipped.
    #[must_use]
    pub fn skipped(&self) -> &[Skipped] {
        &self.skipped
    }
}
