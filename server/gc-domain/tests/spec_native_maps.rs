//! Matchups and native maps: only matchups with a shipped EraLock, same-era ones for native maps, and every battle
//! moved onto worlds of the matchup's era at the start.

mod support;

use gc_content::{Era, MapMode, PerSide, Side};
use gc_domain::{Command, ModEntry, Phase, PhaseName, Settings};
use serde_json::json;
use support::{Driver, Options, content};

/// Republic vs CIS on the all-OT `spec-line` galaxy, with native maps set as given.
fn prequel(native_maps: bool) -> Options {
    let settings = json!({ "factions": { "a": "galactic-republic", "b": "separatist-alliance" }, "expandedMaps": !native_maps });
    Options { settings, ..Options::default() }
}

/// Every battle the frozen galaxy can play: planet links, planet fallbacks, the orbit battle and the galaxy fallback.
fn battles(driver: &Driver) -> Vec<MapMode> {
    let galaxy = &driver.campaign.snapshot().galaxy;
    let planets = galaxy.planets().iter().flat_map(|planet| {
        planet.battle().into_iter().flat_map(|link| link.candidates().cloned().collect::<Vec<_>>()).chain(planet.fallback_battle().cloned())
    });
    planets.chain(galaxy.space_battle().candidates().cloned()).chain(galaxy.fallback_battle().cloned()).collect()
}

#[test]
fn native_maps_refuse_a_cross_era_matchup() {
    let settings = json!({ "galaxyId": "spec-line", "factions": { "a": "galactic-empire", "b": "separatist-alliance" }, "expandedMaps": false });
    let err = Settings::from_json(&settings, &content()).unwrap_err();
    assert!(err.0.starts_with("Expanded maps off needs a same-era matchup"), "{err}");
    let same_era = json!({ "galaxyId": "spec-line", "factions": { "a": "first-order", "b": "resistance" }, "expandedMaps": false });
    assert!(Settings::from_json(&same_era, &content()).is_ok(), "either side order is the era's pair");
}

#[test]
fn a_matchup_without_a_shipped_era_lock_is_refused() {
    let parked = json!({ "galaxyId": "spec-line", "factions": { "a": "galactic-republic", "b": "galactic-empire" } });
    let err = Settings::from_json(&parked, &content()).unwrap_err();
    assert!(err.0.starts_with("galactic-republic vs galactic-empire has no supported EraLock"), "{err}");
}

#[test]
fn the_start_moves_every_battle_onto_a_world_of_the_matchups_era() {
    let driver = Driver::started(&prequel(true));
    let content = content();
    let worlds = content.native_worlds();
    for battle in battles(&driver) {
        assert!(worlds.is_native(&battle, Era::Prequel), "{} / {} is not a Prequel world", battle.map_name, battle.mode_name);
    }
    let ground: Vec<String> = driver
        .campaign
        .snapshot()
        .galaxy
        .planets()
        .iter()
        .flat_map(|planet| planet.battle().into_iter().flat_map(|link| link.candidates().cloned().collect::<Vec<_>>()))
        .filter(|battle| battle.mode != "SpaceBattle")
        .map(|battle| battle.map_name)
        .collect();
    assert!(!ground.is_empty() && ground.iter().all(|map| map == "Geonosis"), "rock planets count as desert: {ground:?}");
}

#[test]
fn a_native_campaign_fights_on_its_eras_world_and_one_without_keeps_the_galaxys_maps() {
    let mut native = Driver::started(&prequel(true));
    native.order(Side::A, "bcap").unwrap();
    native.confirm_both();
    let Phase::Battle { fight, .. } = &native.campaign.turn().phase else { panic!("no battle") };
    assert!(content().native_worlds().is_native(&fight_battle(fight), Era::Prequel), "{}", fight.map);
    let locked = Driver::started(&prequel(false));
    assert!(battles(&locked).iter().any(|battle| battle.map_name == "Tatooine"), "without native maps the galaxy is untouched");
}

/// The catalog battle a fight plays.
fn fight_battle(fight: &gc_domain::Fight) -> MapMode {
    content().maps().by_ids(&fight.map, &fight.mode).expect("the fight is a catalog battle").clone()
}

/// An IOI mod row at `version`, named the way Kyber reports IOI 7.02.
fn ioi(version: &str) -> ModEntry {
    let name = "IOI - Instant Online Improvements V7.02".to_owned();
    ModEntry { name, version: version.to_owned(), nexus_mod_id: Some(3658), nexus_file_id: Some(34662), file_size: None, picture_url: None }
}

/// A two-player lobby with expanded maps on and the given mod list.
fn expanded_with(mods: Vec<ModEntry>) -> Driver {
    let mut d = Driver::lobby(&Options { settings: json!({ "expandedMaps": true }), ..Options::default() });
    d.ok(0, Command::SetMods { mods });
    d
}

/// Expanded maps need IOI 7.02 in the mod list to start.
#[test]
fn expanded_maps_refuse_the_start_without_ioi_7_02() {
    for (mods, what) in [(Vec::new(), "no IOI"), (vec![ioi("7.01")], "IOI 7.01")] {
        let mut d = expanded_with(mods);
        d.auto_ioi = false;
        let started = d.player(0, Command::Start { commanders: PerSide::default() });
        assert!(started.is_err(), "expanded maps started with {what}");
        assert_eq!(d.phase(), PhaseName::Lobby, "{what}");
    }
}

/// Expanded maps start once IOI 7.02 is in the mod list.
#[test]
fn expanded_maps_start_with_ioi_7_02() {
    let mut d = expanded_with(vec![ioi("7.02")]);
    assert!(d.player(0, Command::Start { commanders: PerSide::default() }).is_ok());
}