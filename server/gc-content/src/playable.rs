//! Which battles a campaign may roll: those its EraLock supports (or, on native maps, those on worlds of its
//! era, less what IOI alone cannot run when the campaign runs IOI), with CO-OP modes only in singleplayer.

use rand::RngCore;

use crate::battle_link::{BattleLink, WeightedOption, roll_weighted};
use crate::era_lock::{EraLock, NoSupportedBattle, supported};
use crate::galaxy::Galaxy;
use crate::map_catalog::{MapCatalog, MapMode};
use crate::native_worlds::{Era, NativeWorlds};

/// The battle rules of one campaign.
#[derive(Debug, Clone, Copy)]
pub struct Playable<'a> {
    era_lock: Option<&'a EraLock>,
    native: Option<Native<'a>>,
    catalog: &'a MapCatalog,
    singleplayer: bool,
}

/// A native-maps campaign's era, its world table, and whether it runs IOI.
#[derive(Debug, Clone, Copy)]
struct Native<'a> {
    era: Era,
    worlds: &'a NativeWorlds,
    on_ioi: bool,
}

impl<'a> Playable<'a> {
    /// Rules for a campaign under `era_lock` (none for unlocked eras); `singleplayer` allows CO-OP.
    #[must_use]
    pub fn new(era_lock: Option<&'a EraLock>, catalog: &'a MapCatalog, singleplayer: bool) -> Self {
        Self { era_lock, native: None, catalog, singleplayer }
    }

    /// Rules for a native-maps campaign in `era`: no EraLock, and only battles native to the era (or hero modes),
    /// leaving out those IOI alone cannot run when the campaign runs IOI (`on_ioi`).
    #[must_use]
    pub fn native(era: Era, worlds: &'a NativeWorlds, catalog: &'a MapCatalog, singleplayer: bool, on_ioi: bool) -> Self {
        Self { era_lock: None, native: Some(Native { era, worlds, on_ioi }), catalog, singleplayer }
    }

    /// The active EraLock, if any.
    #[must_use]
    pub fn era_lock(&self) -> Option<&'a EraLock> {
        self.era_lock
    }

    /// True when the campaign may roll `battle`: the catalog still has it (saved campaigns can hold battles of
    /// removed modes), the EraLock runs it (or it is native to the era and IOI runs it), and it is not CO-OP in
    /// multiplayer.
    #[must_use]
    pub fn allows(&self, battle: &MapMode) -> bool {
        self.catalog.by_ids(&battle.map, &battle.mode).is_some()
            && (self.singleplayer || !self.catalog.is_single_player_only(&battle.mode))
            && supported(self.era_lock, battle)
            && self.native.is_none_or(|native| native.worlds.is_playable(battle, native.era, native.on_ioi))
    }

    /// Rolls an allowed battle from `link`, else the first allowed fallback (planet, then galaxy).
    ///
    /// # Errors
    /// Returns [`NoSupportedBattle`] when none of them is allowed.
    pub fn resolve(
        &self,
        link: &BattleLink,
        fallbacks: [Option<&MapMode>; 2],
        rng: &mut dyn RngCore,
    ) -> Result<MapMode, NoSupportedBattle> {
        let options: Vec<WeightedOption> =
            link.weighted_options().into_iter().filter(|option| self.allows(&option.battle)).collect();
        if let Some(chosen) = roll_weighted(&options, rng) {
            return Ok(chosen.battle.clone());
        }
        if let Some(fallback) = fallbacks.into_iter().flatten().find(|fallback| self.allows(fallback)) {
            return Ok(fallback.clone());
        }
        let label = link
            .candidates()
            .next()
            .map_or_else(|| "unknown map".to_owned(), |battle| format!("{} ({})", battle.map_name, battle.mode_name));
        Err(NoSupportedBattle(match self.era_lock {
            Some(lock) => format!("No map/mode or fallback supported by {} (primary: {label})", lock.name),
            None => format!("No valid map/mode option available for {label}"),
        }))
    }

    /// Problems playing `galaxy`: battle links with no allowed battle, planet fallback, or galaxy fallback.
    #[must_use]
    pub fn check_galaxy(&self, galaxy: &Galaxy) -> Vec<String> {
        let galaxy_fallback_ok = galaxy.fallback_battle().is_some_and(|fallback| self.allows(fallback));
        let problem = |label: String, link: &BattleLink, planet_fallback: Option<&MapMode>| {
            let any_ok = link.candidates().any(|battle| self.allows(battle))
                || planet_fallback.is_some_and(|fallback| self.allows(fallback))
                || galaxy_fallback_ok;
            if any_ok {
                return None;
            }
            let summary: Vec<String> =
                link.candidates().map(|battle| format!("{} / {}", battle.map_name, battle.mode_name)).collect();
            let summary = summary.join(", ");
            let co_op_only =
                !self.singleplayer && link.candidates().all(|battle| self.catalog.is_single_player_only(&battle.mode));
            Some(match self.era_lock {
                _ if co_op_only => {
                    format!("{label} ({summary}) only offers singleplayer-only CO-OP modes and has no multiplayer fallback")
                }
                Some(lock) => format!("{label} ({summary}) is unsupported by {} and has no supported fallback", lock.name),
                None => format!("{label} ({summary}) has no playable battle"),
            })
        };
        galaxy
            .planets()
            .iter()
            .filter_map(|planet| problem(format!("Planet \"{}\"", planet.name()), planet.battle()?, planet.fallback_battle()))
            .chain(problem("Orbit battle".to_owned(), galaxy.space_battle(), None))
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use rand::SeedableRng;
    use rand_chacha::ChaCha8Rng;

    use super::*;

    /// The shipped catalog's battle for `map` and `mode`.
    fn battle(catalog: &MapCatalog, map: &str, mode: &str) -> MapMode {
        catalog.resolve(map, mode).unwrap_or_else(|| panic!("{map} / {mode}")).clone()
    }

    /// A link weighting CO-OP Attack 9 to 1 over Galactic Assault.
    fn co_op_heavy(catalog: &MapCatalog) -> BattleLink {
        BattleLink::Weighted {
            options: vec![
                WeightedOption { battle: battle(catalog, "Tatooine", "CO-OP Attack"), weight: 9.0 },
                WeightedOption { battle: battle(catalog, "Tatooine", "Galactic Assault"), weight: 1.0 },
            ],
        }
    }

    #[test]
    fn the_catalog_flags_exactly_the_co_op_modes_by_id_or_name() {
        let catalog = MapCatalog::shipped();
        for mode in ["Mode9", "ModeDefend", "CO-OP Attack", "co-op defend"] {
            assert!(catalog.is_single_player_only(mode), "{mode}");
        }
        for mode in ["PlanetaryBattles", "Galactic Assault", "Mode1", "Blast"] {
            assert!(!catalog.is_single_player_only(mode), "{mode}");
        }
    }

    #[test]
    fn multiplayer_never_rolls_co_op_and_singleplayer_still_does() {
        let catalog = MapCatalog::shipped();
        let link = co_op_heavy(&catalog);
        let mut rng = ChaCha8Rng::seed_from_u64(7);
        let roll = |singleplayer: bool, rng: &mut ChaCha8Rng| {
            (0..200)
                .map(|_| Playable::new(None, &catalog, singleplayer).resolve(&link, [None, None], rng).unwrap().mode)
                .collect::<std::collections::BTreeSet<_>>()
        };
        assert_eq!(roll(false, &mut rng).into_iter().collect::<Vec<_>>(), ["PlanetaryBattles"]);
        assert_eq!(roll(true, &mut rng).into_iter().collect::<Vec<_>>(), ["Mode9", "PlanetaryBattles"]);
    }

    #[test]
    fn multiplayer_skips_a_co_op_fallback_for_the_galaxy_fallback_and_errs_when_only_co_op_is_left() {
        let catalog = MapCatalog::shipped();
        let defend = BattleLink::Fixed(battle(&catalog, "Tatooine", "CO-OP Defend"));
        let attack = battle(&catalog, "Tatooine", "CO-OP Attack");
        let blast = battle(&catalog, "Tatooine", "Blast");
        let mut rng = ChaCha8Rng::seed_from_u64(1);
        let multiplayer = Playable::new(None, &catalog, false);
        assert_eq!(multiplayer.resolve(&defend, [Some(&attack), Some(&blast)], &mut rng).unwrap(), blast);
        assert!(multiplayer.resolve(&defend, [Some(&attack), None], &mut rng).is_err());
        let singleplayer = Playable::new(None, &catalog, true);
        assert_eq!(singleplayer.resolve(&defend, [Some(&attack), Some(&blast)], &mut rng).unwrap().mode, "ModeDefend");
    }

    #[test]
    fn an_era_lock_still_falls_back_past_battles_it_cannot_run() {
        let catalog = MapCatalog::shipped();
        let tatooine = battle(&catalog, "Tatooine", "Galactic Assault");
        let hoth = battle(&catalog, "Hoth", "Galactic Assault");
        let lock = EraLock::for_tests("X", [(tatooine.map.clone(), tatooine.mode.clone())]);
        let rules = Playable::new(Some(&lock), &catalog, false);
        let mut rng = ChaCha8Rng::seed_from_u64(3);
        assert_eq!(rules.resolve(&BattleLink::Fixed(tatooine.clone()), [Some(&hoth), None], &mut rng).unwrap(), hoth);
        let none = rules.resolve(&BattleLink::Fixed(tatooine.clone()), [Some(&tatooine), None], &mut rng);
        assert!(none.unwrap_err().to_string().starts_with("No map/mode or fallback supported by X"));
    }

    #[test]
    fn native_maps_never_roll_a_native_battle_ioi_cannot_run() {
        let catalog = MapCatalog::shipped();
        let worlds = NativeWorlds::shipped(&catalog);
        let stalled = battle(&catalog, "Yavin 4", "CO-OP Attack");
        let assault = battle(&catalog, "Yavin 4", "Galactic Assault");
        let link = BattleLink::Fixed(stalled.clone());
        let rules = Playable::native(Era::Ot, &worlds, &catalog, true, true);
        assert!(!rules.allows(&stalled));
        assert_eq!(rules.resolve(&link, [Some(&assault), None], &mut ChaCha8Rng::seed_from_u64(2)).unwrap(), assault);
    }

    #[test]
    fn a_saved_battle_of_a_removed_mode_falls_back() {
        let catalog = MapCatalog::shipped();
        let removed = MapMode {
            map: "S9_3/Scarif/Levels/MP/Scarif_02/Scarif_02".to_owned(),
            mode: "ModeGcGround".to_owned(),
            map_name: "Scarif".to_owned(),
            mode_name: "Supremacy Ground".to_owned(),
        };
        let assault = battle(&catalog, "Tatooine", "Galactic Assault");
        let rules = Playable::new(None, &catalog, false);
        assert!(!rules.allows(&removed));
        let picked = rules.resolve(&BattleLink::Fixed(removed), [Some(&assault), None], &mut ChaCha8Rng::seed_from_u64(5));
        assert_eq!(picked.unwrap(), assault);
    }

    #[test]
    fn native_maps_without_ioi_ignore_what_ioi_cannot_run() {
        let catalog = MapCatalog::shipped();
        let worlds = NativeWorlds::shipped(&catalog);
        let rules = Playable::native(Era::Ot, &worlds, &catalog, true, false);
        assert!(rules.allows(&battle(&catalog, "Yavin 4", "CO-OP Attack")));
    }
}
