//! Picks the Kyber map and mode for a battle, honoring the era's EraLock (or native maps), CO-OP's
//! singleplayer-only rule, and the fallback chain.

use gc_content::{BattleLink, Content, Galaxy, MapMode, Playable, Side, WeightedOption, roll_weighted};
use rand::RngCore;

use crate::settings::Settings;

/// Kyber's mode id for full Supremacy, the only mode orbit fights use.
const SUPREMACY_MODE: &str = "Mode1";

/// The battle rules for the campaign's factions: native maps of their era when cross-era battles are off, else their
/// EraLock; CO-OP only when `singleplayer`.
#[must_use]
pub fn playable<'a>(content: &'a Content, settings: &Settings, singleplayer: bool) -> Playable<'a> {
    if !settings.expanded_maps
        && let Some(era) = settings.native_era()
    {
        return Playable::native(era, content.native_worlds(), content.maps(), singleplayer, settings.runs_ioi());
    }
    let factions = &settings.factions;
    let lock = content.era_locks().for_matchup(factions[Side::A].as_str(), factions[Side::B].as_str());
    Playable::new(lock, content.maps(), singleplayer)
}

/// Rolls one allowed full-Supremacy battle from `candidates`, if any is allowed.
fn roll_supremacy(candidates: Vec<WeightedOption>, rules: &Playable<'_>, rng: &mut dyn RngCore) -> Option<MapMode> {
    let usable: Vec<WeightedOption> =
        candidates.into_iter().filter(|option| option.battle.mode == SUPREMACY_MODE && rules.allows(&option.battle)).collect();
    roll_weighted(&usable, rng).map(|option| option.battle.clone())
}

/// Equal-weight options for a list of battles.
fn equal_weights(battles: &[MapMode]) -> Vec<WeightedOption> {
    battles.iter().map(|battle| WeightedOption { battle: battle.clone(), weight: 1.0 }).collect()
}

/// The battle for a ship-versus-ship fight at `planet`: the planet's Supremacy options, its fallback,
/// Supremacy for its look, any Supremacy, the galaxy fallback, then the galaxy's space battle.
#[must_use]
pub fn orbit_battle(galaxy: &Galaxy, planet: &str, rules: &Playable<'_>, content: &Content, rng: &mut dyn RngCore) -> MapMode {
    let row = galaxy.planet(planet);
    let planet_options = row.and_then(|row| row.battle()).map(BattleLink::weighted_options);
    let fallback = row.and_then(|row| row.fallback_battle()).map(|battle| vec![WeightedOption { battle: battle.clone(), weight: 1.0 }]);
    let by_look = row.and_then(|row| row.layout().look).map(|look| equal_weights(content.supremacy().for_look(look)));
    let any = Some(equal_weights(content.supremacy().playable()));
    for candidates in [planet_options, fallback, by_look, any].into_iter().flatten() {
        if let Some(hit) = roll_supremacy(candidates, rules, rng) {
            return hit;
        }
    }
    if let Some(fallback) = galaxy.fallback_battle().filter(|battle| rules.allows(battle)) {
        return fallback.clone();
    }
    pick(galaxy.space_battle(), [galaxy.fallback_battle(), None], rules, rng)
}

/// The battle for a ground fight at `planet`: its link, then its fallback, then the galaxy fallback.
#[must_use]
pub fn ground_battle(galaxy: &Galaxy, planet: &str, rules: &Playable<'_>, rng: &mut dyn RngCore) -> MapMode {
    let row = galaxy.planet(planet);
    match row.and_then(|row| row.battle()) {
        Some(link) => pick(link, [row.and_then(|row| row.fallback_battle()), galaxy.fallback_battle()], rules, rng),
        None => pick(galaxy.space_battle(), [galaxy.fallback_battle(), None], rules, rng),
    }
}

/// Rolls an allowed battle; if none is allowed, plays the link's first option anyway rather than stall
/// the campaign (settings validation makes this unreachable for shipped content).
fn pick(link: &BattleLink, fallbacks: [Option<&MapMode>; 2], rules: &Playable<'_>, rng: &mut dyn RngCore) -> MapMode {
    rules.resolve(link, fallbacks, rng).unwrap_or_else(|_| {
        link.candidates().next().cloned().unwrap_or_else(|| MapMode {
            map: String::new(),
            mode: String::new(),
            map_name: String::new(),
            mode_name: String::new(),
        })
    })
}
