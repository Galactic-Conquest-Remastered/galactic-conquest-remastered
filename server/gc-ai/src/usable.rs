//! Which shop categories a battle lets a side use, and how likely the side's coming battles are to use each one.
//!
//! Vehicles and heroes exist only in Galactic Assault, Supremacy (orbit fights are always Supremacy) and co-op; Blast,
//! Strike and Extraction field troopers only, Jetpack Cargo its own troopers with no reinforcements, space modes none
//! of our units, hero modes only heroes. Upgrades go wherever troopers fight. A shop buy is only worth what the side
//! will get to use of it.

use std::collections::BTreeMap;

use gc_content::{BattleLink, Galaxy, Side};

use crate::map::Map;
use crate::state::State;

/// Shop category ids.
const REINFORCEMENTS: &str = "reinforcements";
/// Vehicles category id.
const VEHICLES: &str = "vehicles";
/// Heroes category id.
const HEROES: &str = "heroes";
/// Upgrades category id.
const UPGRADES: &str = "upgrades";
/// The categories a usable share is kept for.
const CATEGORIES: [&str; 4] = [REINFORCEMENTS, VEHICLES, HEROES, UPGRADES];
/// Kyber ids of the modes with vehicles and heroes: Galactic Assault, Supremacy, CO-OP Attack and CO-OP Defend.
const FULL_MODES: [&str; 4] = ["PlanetaryBattles", "Mode1", "Mode9", "ModeDefend"];
/// Kyber id of Jetpack Cargo: troopers on fixed jetpack kits, no reinforcements, vehicles or heroes.
const JETPACK_CARGO: &str = "ModeC";
/// Kyber ids of space modes: Starfighter Assault and Hero Starfighters.
const SPACE_MODES: [&str; 2] = ["SpaceBattle", "Mode7"];
/// Kyber ids of hero-only modes: Heroes Versus Villains and Hero Showdown.
const HERO_MODES: [&str; 2] = ["HeroesVersusVillains", "Mode6"];
/// Kyber id of Supremacy, the mode every orbit fight uses.
const SUPREMACY: &str = "Mode1";
/// Weight of the coming battles in a usable share; the rest is the whole galaxy, since stock carries over.
const NEXT_WEIGHT: f64 = 0.6;

/// True when a battle in Kyber mode `mode` lets a side use shop rows of `category` (user, 2026-12-12). Troop modes
/// (Blast, Strike, Extraction) take reinforcements and upgrades only, as does any mode not named here; Ewok Hunt
/// never comes up in campaign battles. A category not named here is always usable.
#[must_use]
pub fn usable(mode: &str, category: &str) -> bool {
    if !CATEGORIES.contains(&category) {
        return true;
    }
    if FULL_MODES.contains(&mode) {
        return true;
    }
    if SPACE_MODES.contains(&mode) {
        return false;
    }
    if HERO_MODES.contains(&mode) {
        return category == HEROES;
    }
    if mode == JETPACK_CARGO {
        return category == UPGRADES;
    }
    category == REINFORCEMENTS || category == UPGRADES
}

/// How likely each shop category is to be usable in a side's coming battles, 0 to 1.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Usability {
    shares: BTreeMap<&'static str, f64>,
}

impl Usability {
    /// Every category always usable.
    #[cfg(test)]
    pub(crate) fn full() -> Self {
        Usability { shares: CATEGORIES.iter().map(|category| (*category, 1.0)).collect() }
    }

    /// The shares for `side`: [`NEXT_WEIGHT`] from the battles likely soon (the planned attack on `landing`, else
    /// its worlds an enemy ship can reach next turn), the rest from every planet's ground battle.
    pub(crate) fn coming(galaxy: &Galaxy, map: &Map, state: &State, side: Side, landing: Option<usize>) -> Self {
        let enemy = side.opponent();
        let battle_at = |planet: usize| Battle { galaxy, id: map.id(planet).as_str(), orbit: state.ship_at(enemy, planet) };
        let next: Vec<Battle<'_>> = landing.filter(|to| state.ship_at(enemy, *to) || state.owner(*to) == Some(enemy)).map_or_else(
            || {
                let reach = state.reach(map, enemy);
                map.planets().filter(|planet| state.owner(*planet) == Some(side) && reach[*planet] <= 1).map(battle_at).collect()
            },
            |target| vec![battle_at(target)],
        );
        let all: Vec<Battle<'_>> = map.planets().map(|planet| Battle { galaxy, id: map.id(planet).as_str(), orbit: false }).collect();
        let shares = CATEGORIES
            .iter()
            .map(|category| {
                let later = mean(&all, category);
                let share = if next.is_empty() { later } else { NEXT_WEIGHT * mean(&next, category) + (1.0 - NEXT_WEIGHT) * later };
                (*category, share)
            })
            .collect();
        Usability { shares }
    }

    /// The share of `category`; 1 for a category not tracked.
    pub(crate) fn of(&self, category: &str) -> f64 {
        self.shares.get(category).copied().unwrap_or(1.0)
    }
}

/// One possible battle: a planet's ground roll, or an orbit fight there.
struct Battle<'a> {
    galaxy: &'a Galaxy,
    id: &'a str,
    orbit: bool,
}

impl Battle<'_> {
    /// The chance this battle lets a side use `category`, from its modes' roll weights; `None` for a planet with no
    /// battle of its own (it falls back to the galaxy's, which is not modeled).
    fn share(&self, category: &str) -> Option<f64> {
        if self.orbit {
            return Some(f64::from(u8::from(usable(SUPREMACY, category))));
        }
        let options = self.galaxy.planet(self.id)?.battle().map(BattleLink::weighted_options)?;
        let total: f64 = options.iter().map(|option| option.weight).sum();
        let hit: f64 = options.iter().filter(|option| usable(&option.battle.mode, category)).map(|option| option.weight).sum();
        (total > 0.0).then(|| hit / total)
    }
}

/// The mean share of `category` over `battles` with a battle of their own; 1 when none has one.
fn mean(battles: &[Battle<'_>], category: &str) -> f64 {
    let shares: Vec<f64> = battles.iter().filter_map(|battle| battle.share(category)).collect();
    if shares.is_empty() { 1.0 } else { shares.iter().sum::<f64>() / f64::from(u32::try_from(shares.len()).unwrap_or(u32::MAX)) }
}

#[cfg(test)]
mod tests {
    use gc_content::Side;

    use super::{Usability, usable};
    use crate::fixture::board;

    #[test]
    fn modes_allow_what_they_field() {
        for category in ["reinforcements", "vehicles", "heroes", "upgrades"] {
            assert!(usable("PlanetaryBattles", category) && usable("Mode1", category), "{category} in Galactic Assault and Supremacy");
            assert!(!usable("SpaceBattle", category), "{category} in Starfighter Assault");
        }
        for mode in ["Blast", "PlanetaryMissions", "Mode5"] {
            assert!(usable(mode, "reinforcements") && usable(mode, "upgrades"), "troops in {mode}");
            assert!(!usable(mode, "vehicles") && !usable(mode, "heroes"), "no vehicles or heroes in {mode}");
        }
        assert!(usable("HeroesVersusVillains", "heroes") && !usable("HeroesVersusVillains", "reinforcements"));
        for mode in ["Mode9", "ModeDefend"] {
            assert!(["reinforcements", "vehicles", "heroes"].iter().all(|category| usable(mode, category)), "co-op {mode} fields everything");
        }
        assert!(!usable("ModeC", "reinforcements") && !usable("ModeC", "vehicles") && usable("ModeC", "upgrades"), "Jetpack Cargo");
    }

    #[test]
    fn shares_follow_the_galaxy_battles() {
        let (map, state, view) = board("classic", "all-planets", Side::A);
        let shares = Usability::coming(&view.galaxy, &map, &state, Side::A, None);
        assert!(shares.of("reinforcements") > 0.0 && shares.of("reinforcements") <= 1.0);
        assert!(shares.of("vehicles") <= shares.of("reinforcements"), "vehicles are never more usable than troopers");
        assert!(shares.of("vehicles") > 0.0, "the test galaxy has Galactic Assault and Supremacy worlds");
        assert!((Usability::full().of("heroes") - 1.0).abs() < 1e-9);
    }
}
