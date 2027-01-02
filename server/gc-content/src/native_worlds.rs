//! Battlefront worlds by era and planet type, and the move of a planet's battles onto worlds of the campaign's
//! era when it plays native maps (no EraLock, so only battles IOI alone runs).

use std::collections::HashSet;

use rand::{Rng, RngCore};
use serde::{Deserialize, Serialize};

use crate::battle_link::{BattleLink, WeightedOption};
use crate::galaxy::{ERA_MATCHUPS, EraFallback, Look};
use crate::ioi::Ioi;
use crate::issue::Issue;
use crate::map_catalog::{MapCatalog, MapMode};

/// The shipped world table.
const SHIPPED: &str = include_str!("../data/native-worlds.json");
/// Hero mode ids: they mix every era's heroes, so they keep their world in any era.
const HERO_MODES: [&str; 3] = ["HeroesVersusVillains", "Mode6", "Mode7"];
/// Mode ids fought in space; a space match is only moved onto another space battle.
const SPACE_MODES: [&str; 2] = ["SpaceBattle", "Mode7"];

/// A Star Wars era: the one a world's native teams belong to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Era {
    /// Original trilogy: Rebel Alliance and Galactic Empire.
    Ot,
    /// Prequels: Galactic Republic and Separatist Alliance.
    Prequel,
    /// Sequels: Resistance and First Order.
    Sequel,
}

impl Era {
    /// Every era in the order of [`ERA_MATCHUPS`].
    pub const ALL: [Era; 3] = [Era::Ot, Era::Prequel, Era::Sequel];

    /// The era a faction pair plays in, when both factions are that era's pair (in either order).
    #[must_use]
    pub fn of_matchup(a: &str, b: &str) -> Option<Era> {
        Era::ALL.into_iter().find(|era| {
            let (light, dark) = era.factions();
            (a == light && b == dark) || (a == dark && b == light)
        })
    }

    /// The era's faction pair: the light faction (Kyber team 1 on its native maps) first.
    #[must_use]
    pub fn factions(self) -> (&'static str, &'static str) {
        match self {
            Era::Ot => ERA_MATCHUPS[0],
            Era::Prequel => ERA_MATCHUPS[1],
            Era::Sequel => ERA_MATCHUPS[2],
        }
    }
}

/// One Battlefront world: its era, the planet types it stands in for, and its catalog map names.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct World {
    /// Display name.
    pub name: String,
    /// The era its native teams belong to.
    pub era: Era,
    /// Planet types it matches; empty for space and ship maps.
    pub looks: Vec<Look>,
    /// Map display names it covers across every mode (e.g. `Tatooine - Mos Eisley`).
    pub maps: Vec<String>,
}

/// File shape of `native-worlds.json`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct WorldsFile {
    schema_version: u64,
    worlds: Vec<World>,
}

/// Every Battlefront world, each catalog map name in exactly one, and the battles IOI cannot run on them.
#[derive(Debug, Clone)]
pub struct NativeWorlds {
    worlds: Vec<World>,
    ioi: Ioi,
}

impl NativeWorlds {
    /// Loads the shipped world table and IOI table against `catalog`.
    ///
    /// # Panics
    /// Panics when an embedded file is invalid, which a unit test rules out.
    #[must_use]
    pub fn shipped(catalog: &MapCatalog) -> Self {
        Self::parse(SHIPPED, Ioi::shipped(catalog), catalog).expect("shipped native-worlds.json is valid")
    }

    /// Parses a world table played on `ioi`; every catalog map name must belong to exactly one world and every
    /// name must be in the catalog.
    ///
    /// # Errors
    /// Returns the issues found.
    pub fn parse(text: &str, ioi: Ioi, catalog: &MapCatalog) -> Result<Self, Vec<Issue>> {
        let file: WorldsFile = serde_json::from_str(text).map_err(|err| vec![Issue::file(err.to_string())])?;
        let mut issues = Vec::new();
        if file.schema_version != 1 {
            issues.push(Issue::new("schemaVersion", "Expected schemaVersion 1"));
        }
        let known: HashSet<&str> = catalog.mode_names().iter().flat_map(|mode| catalog.maps_for(mode)).map(String::as_str).collect();
        let mut seen = HashSet::new();
        for (index, world) in file.worlds.iter().enumerate() {
            for map in &world.maps {
                if !known.contains(map.as_str()) {
                    issues.push(Issue::new(format!("worlds.{index}"), format!("Unknown map \"{map}\" in native-worlds.json")));
                }
                if !seen.insert(map.as_str()) {
                    issues.push(Issue::new(format!("worlds.{index}"), format!("Map \"{map}\" is in two worlds")));
                }
            }
        }
        let mut missing: Vec<&str> = known.difference(&seen).copied().collect();
        missing.sort_unstable();
        issues.extend(missing.into_iter().map(|map| Issue::new("worlds", format!("Map \"{map}\" has no world"))));
        if issues.is_empty() { Ok(Self { worlds: file.worlds, ioi }) } else { Err(issues) }
    }

    /// Every world, in file order.
    #[must_use]
    pub fn worlds(&self) -> &[World] {
        &self.worlds
    }

    /// The world a battle is fought on.
    #[must_use]
    pub fn world_of(&self, battle: &MapMode) -> Option<&World> {
        self.worlds.iter().find(|world| world.maps.contains(&battle.map_name))
    }

    /// True when `battle` may be played in `era` without an EraLock: a hero mode, or a world of that era.
    #[must_use]
    pub fn is_native(&self, battle: &MapMode, era: Era) -> bool {
        is_hero_mode(&battle.mode) || self.world_of(battle).is_some_and(|world| world.era == era)
    }

    /// True when a native-maps campaign in `era` may play `battle`: it is native to the era, and IOI alone runs it
    /// when the campaign runs IOI (`on_ioi`); without IOI, IOI's unsupported battles do not matter.
    #[must_use]
    pub fn is_playable(&self, battle: &MapMode, era: Era, on_ioi: bool) -> bool {
        self.is_native(battle, era) && (!on_ioi || self.ioi.supports(battle))
    }
}

/// True for a hero mode id.
fn is_hero_mode(mode: &str) -> bool {
    HERO_MODES.contains(&mode)
}

/// True for a mode id fought in space.
fn is_space_mode(mode: &str) -> bool {
    SPACE_MODES.contains(&mode)
}

/// The planet type a world must have to stand in for a planet of `look`; rock planets count as desert.
fn wanted_look(look: Look) -> Look {
    if look == Look::Rock { Look::Desert } else { look }
}

/// A random element of a slice.
fn pick<'a, T>(items: &'a [T], rng: &mut dyn RngCore) -> Option<&'a T> {
    if items.is_empty() { None } else { items.get(rng.random_range(0..items.len())) }
}

/// Moves battles onto worlds of one era: what [`crate::Galaxy::with_native_battles`] applies per planet.
#[derive(Debug, Clone, Copy)]
pub struct NativeRemap<'a> {
    era: Era,
    worlds: &'a NativeWorlds,
    catalog: &'a MapCatalog,
    singleplayer: bool,
    on_ioi: bool,
}

/// One planet's replacement world for one kind of match, drawn the first time a match needs it.
#[derive(Default, Clone, Copy)]
enum Pick<'a> {
    /// No match of this kind has needed a replacement yet.
    #[default]
    Undrawn,
    /// The world drawn; `None` when the era has no world for this kind.
    Drawn(Option<&'a World>),
}

/// The replacement worlds one planet has drawn so far: one for its ground matches and one for its space matches.
#[derive(Default)]
pub(crate) struct Picks<'a> {
    ground: Pick<'a>,
    space: Pick<'a>,
}

impl<'a> NativeRemap<'a> {
    /// Rules for a campaign in `era`; `singleplayer` allows CO-OP modes when a new mode is drawn, and `on_ioi`
    /// (the campaign runs IOI) keeps battles IOI cannot run out.
    #[must_use]
    pub fn new(era: Era, worlds: &'a NativeWorlds, catalog: &'a MapCatalog, singleplayer: bool, on_ioi: bool) -> Self {
        Self { era, worlds, catalog, singleplayer, on_ioi }
    }

    /// The link and fallback of one planet of `look` (none for galaxy-wide battles) on worlds of the era; `own`
    /// holds the matches the map names to stand in for the planet's.
    pub(crate) fn planet(
        &self,
        look: Option<Look>,
        link: Option<&BattleLink>,
        fallback: Option<&MapMode>,
        own: &[EraFallback],
        rng: &mut dyn RngCore,
    ) -> (Option<BattleLink>, Option<MapMode>) {
        let mut picks = Picks::default();
        let link = link.map(|link| self.link(link, look, own, &mut picks, rng));
        let fallback = fallback.map(|battle| self.battle(battle, look, own, &mut picks, rng));
        (link, fallback)
    }

    /// A link with every option moved; options that land on the same battle are merged and their weights added.
    fn link(
        &self,
        link: &BattleLink,
        look: Option<Look>,
        own: &[EraFallback],
        picks: &mut Picks<'a>,
        rng: &mut dyn RngCore,
    ) -> BattleLink {
        match link {
            BattleLink::Fixed(battle) => BattleLink::Fixed(self.battle(battle, look, own, picks, rng)),
            BattleLink::Weighted { options } => {
                let mut merged: Vec<WeightedOption> = Vec::new();
                for option in options {
                    let battle = self.battle(&option.battle, look, own, picks, rng);
                    match merged.iter_mut().find(|seen| seen.battle.map == battle.map && seen.battle.mode == battle.mode) {
                        Some(seen) => seen.weight += option.weight,
                        None => merged.push(WeightedOption { battle, weight: option.weight }),
                    }
                }
                BattleLink::Weighted { options: merged }
            }
        }
    }

    /// One match: kept when playable (native, and run by IOI when the campaign runs IOI), else the map's own
    /// stand-in for this era when it is playable, else the planet's replacement world, in the same mode when it
    /// has it.
    fn battle(
        &self,
        battle: &MapMode,
        look: Option<Look>,
        own: &[EraFallback],
        picks: &mut Picks<'a>,
        rng: &mut dyn RngCore,
    ) -> MapMode {
        if self.worlds.is_playable(battle, self.era, self.on_ioi) {
            return battle.clone();
        }
        let named = own
            .iter()
            .filter(|row| row.era == self.era && row.backs.map == battle.map && row.backs.mode == battle.mode)
            .map(|row| &row.battle)
            .find(|row| {
                (self.singleplayer || !self.catalog.is_single_player_only(&row.mode))
                    && self.worlds.is_playable(row, self.era, self.on_ioi)
            });
        if let Some(named) = named {
            return named.clone();
        }
        let space = is_space_mode(&battle.mode);
        let slot = if space { &mut picks.space } else { &mut picks.ground };
        if let Pick::Undrawn = slot {
            *slot = Pick::Drawn(self.draw_world(look, space, rng));
        }
        let Pick::Drawn(Some(world)) = *slot else { return battle.clone() };
        let options = self.battles_on(world, space);
        let same_mode: Vec<MapMode> = options.iter().filter(|option| option.mode == battle.mode).cloned().collect();
        pick(&same_mode, rng).or_else(|| pick(&options, rng)).cloned().unwrap_or_else(|| battle.clone())
    }

    /// A world of the era with battles of the right kind: one of the planet's type when there is one, else any.
    fn draw_world(&self, look: Option<Look>, space: bool, rng: &mut dyn RngCore) -> Option<&'a World> {
        let candidates: Vec<&World> = self
            .worlds
            .worlds()
            .iter()
            .filter(|world| world.era == self.era && !self.battles_on(world, space).is_empty())
            .collect();
        let typed: Vec<&World> = look
            .map(wanted_look)
            .map(|look| candidates.iter().copied().filter(|world| world.looks.contains(&look)).collect())
            .unwrap_or_default();
        pick(&typed, rng).or_else(|| pick(&candidates, rng)).copied()
    }

    /// The playable battles a world offers in space or on the ground, without hero modes, and CO-OP only in
    /// singleplayer.
    fn battles_on(&self, world: &World, space: bool) -> Vec<MapMode> {
        self.catalog
            .mode_names()
            .iter()
            .filter(|mode| self.singleplayer || !self.catalog.is_single_player_only(mode))
            .flat_map(|mode| {
                world.maps.iter().filter_map(move |map| self.catalog.resolve(map, mode).filter(|hit| hit.map_name == *map))
            })
            .filter(|battle| !is_hero_mode(&battle.mode) && is_space_mode(&battle.mode) == space)
            .filter(|battle| self.worlds.is_playable(battle, self.era, self.on_ioi))
            .cloned()
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use rand::SeedableRng;
    use rand_chacha::ChaCha8Rng;

    use super::*;

    /// The shipped catalog and world table.
    fn shipped() -> (MapCatalog, NativeWorlds) {
        let catalog = MapCatalog::shipped();
        let worlds = NativeWorlds::shipped(&catalog);
        (catalog, worlds)
    }

    /// The shipped catalog's battle for `map` and `mode`.
    fn battle(catalog: &MapCatalog, map: &str, mode: &str) -> MapMode {
        catalog.resolve(map, mode).unwrap_or_else(|| panic!("{map} / {mode}")).clone()
    }

    #[test]
    fn every_catalog_map_has_one_world() {
        let (_, worlds) = shipped();
        assert_eq!(worlds.worlds().iter().filter(|world| world.era == Era::Prequel).count(), 8);
    }

    #[test]
    fn eras_are_the_same_era_pairs_in_either_order() {
        assert_eq!(Era::of_matchup("galactic-empire", "rebel-alliance"), Some(Era::Ot));
        assert_eq!(Era::of_matchup("galactic-republic", "separatist-alliance"), Some(Era::Prequel));
        assert_eq!(Era::of_matchup("galactic-republic", "galactic-empire"), None);
        assert_eq!(Era::Sequel.factions(), ("resistance", "first-order"));
    }

    #[test]
    fn a_native_match_and_a_hero_match_are_kept() {
        let (catalog, worlds) = shipped();
        let remap = NativeRemap::new(Era::Prequel, &worlds, &catalog, false, true);
        let naboo = BattleLink::Fixed(battle(&catalog, "Naboo", "Galactic Assault"));
        let heroes = battle(&catalog, "Hoth", "Heroes Versus Villains");
        let mut rng = ChaCha8Rng::seed_from_u64(1);
        assert_eq!(remap.planet(Some(Look::Desert), Some(&naboo), Some(&heroes), &[], &mut rng), (Some(naboo), Some(heroes)));
    }

    #[test]
    fn a_native_match_ioi_cannot_run_moves_and_the_draw_never_offers_one() {
        let (catalog, worlds) = shipped();
        let remap = NativeRemap::new(Era::Ot, &worlds, &catalog, true, true);
        let yavin = battle(&catalog, "Yavin 4", "CO-OP Attack");
        let kamino = battle(&catalog, "Kamino", "CO-OP Attack");
        assert!(worlds.is_native(&yavin, Era::Ot) && !worlds.is_playable(&yavin, Era::Ot, true));
        let link = BattleLink::Fixed(yavin);
        for seed in 0..40 {
            let (Some(BattleLink::Fixed(moved)), Some(fallback)) =
                remap.planet(Some(Look::Forest), Some(&link), Some(&kamino), &[], &mut ChaCha8Rng::seed_from_u64(seed))
            else {
                panic!("fixed link and fallback")
            };
            for placed in [moved, fallback] {
                assert!(worlds.is_playable(&placed, Era::Ot, true), "{placed:?}");
            }
        }
    }

    #[test]
    fn without_ioi_a_native_match_ioi_cannot_run_is_kept() {
        let (catalog, worlds) = shipped();
        let remap = NativeRemap::new(Era::Ot, &worlds, &catalog, true, false);
        let yavin = BattleLink::Fixed(battle(&catalog, "Yavin 4", "CO-OP Attack"));
        let mut rng = ChaCha8Rng::seed_from_u64(1);
        assert!(worlds.is_playable(&battle(&catalog, "Yavin 4", "CO-OP Attack"), Era::Ot, false));
        assert_eq!(remap.planet(Some(Look::Forest), Some(&yavin), None, &[], &mut rng).0, Some(yavin));
    }

    #[test]
    fn a_foreign_match_moves_to_an_era_world_of_the_planet_type_in_the_same_mode() {
        let (catalog, worlds) = shipped();
        let remap = NativeRemap::new(Era::Prequel, &worlds, &catalog, false, true);
        let takodana = BattleLink::Fixed(battle(&catalog, "Takodana", "Supremacy"));
        for seed in 0..20 {
            let (link, _) = remap.planet(Some(Look::Forest), Some(&takodana), None, &[], &mut ChaCha8Rng::seed_from_u64(seed));
            let Some(BattleLink::Fixed(moved)) = link else { panic!("fixed") };
            assert!(["Naboo", "Kashyyyk"].contains(&moved.map_name.as_str()), "{}", moved.map_name);
            assert_eq!(moved.mode, "Mode1");
        }
    }

    #[test]
    fn every_foreign_match_of_a_planet_uses_one_world() {
        let (catalog, worlds) = shipped();
        let remap = NativeRemap::new(Era::Prequel, &worlds, &catalog, false, true);
        let link = BattleLink::Weighted {
            options: vec![
                WeightedOption { battle: battle(&catalog, "Takodana", "Blast"), weight: 1.0 },
                WeightedOption { battle: battle(&catalog, "Takodana", "Galactic Assault"), weight: 3.0 },
            ],
        };
        for seed in 0..20 {
            let (Some(BattleLink::Weighted { options }), _) =
                remap.planet(Some(Look::Forest), Some(&link), None, &[], &mut ChaCha8Rng::seed_from_u64(seed))
            else {
                panic!("weighted")
            };
            let worlds_used: HashSet<&str> =
                options.iter().map(|option| worlds.world_of(&option.battle).unwrap().name.as_str()).collect();
            assert_eq!(worlds_used.len(), 1, "{worlds_used:?}");
        }
    }

    #[test]
    fn a_rock_planet_takes_a_desert_world_and_a_missing_mode_is_drawn_from_the_world() {
        let (catalog, worlds) = shipped();
        let remap = NativeRemap::new(Era::Sequel, &worlds, &catalog, false, true);
        let extraction = BattleLink::Fixed(battle(&catalog, "Kessel", "Extraction"));
        for seed in 0..20 {
            let (Some(BattleLink::Fixed(moved)), _) =
                remap.planet(Some(Look::Rock), Some(&extraction), None, &[], &mut ChaCha8Rng::seed_from_u64(seed))
            else {
                panic!("fixed")
            };
            assert!(["Jakku", "Crait"].contains(&moved.map_name.as_str()), "{}", moved.map_name);
            assert!(!catalog.is_single_player_only(&moved.mode) && !is_hero_mode(&moved.mode), "{}", moved.mode);
        }
    }

    #[test]
    fn a_space_match_stays_in_space_and_co_op_is_drawn_only_in_singleplayer() {
        let (catalog, worlds) = shipped();
        let space = BattleLink::Fixed(battle(&catalog, "Ryloth", "Starfighter Assault"));
        let remap = NativeRemap::new(Era::Ot, &worlds, &catalog, false, true);
        let (Some(BattleLink::Fixed(moved)), _) = remap.planet(None, Some(&space), None, &[], &mut ChaCha8Rng::seed_from_u64(4)) else {
            panic!("fixed")
        };
        assert!(["Fondor", "Endor"].contains(&moved.map_name.as_str()) && moved.mode == "SpaceBattle", "{moved:?}");
        let venator = battle(&catalog, "Republic Venator", "CO-OP Attack");
        let multiplayer = NativeRemap::new(Era::Sequel, &worlds, &catalog, false, true);
        for seed in 0..20 {
            let (_, Some(moved)) = multiplayer.planet(None, None, Some(&venator), &[], &mut ChaCha8Rng::seed_from_u64(seed)) else {
                panic!("fallback")
            };
            assert!(!catalog.is_single_player_only(&moved.mode), "{moved:?}");
        }
    }
}
