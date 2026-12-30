//! Galaxy parsing, cross-field rules, and matchup resolution tests.

use serde_json::{Value, json};

use super::*;
use crate::issue::Issue;
use crate::map_catalog::MapCatalog;
use crate::native_worlds::{NativeRemap, NativeWorlds};
use rand::SeedableRng;
use rand_chacha::ChaCha8Rng;

/// Layout row used by every test planet.
fn layout(x: f64, z: f64, look: &str) -> Value {
    json!({ "x": x, "z": z, "radius": 0.5, "look": look, "blurb": "Test world." })
}

/// A valid four-planet galaxy with capitals, as in the TS fixtures.
fn minimal() -> Value {
    json!({
        "schemaVersion": 1,
        "id": "test-galaxy",
        "name": "Test Galaxy",
        "planets": [
            { "id": "a", "name": "Alpha", "owner": "a", "winMultiplier": 0.1, "capital": "a",
              "layout": layout(-6.0, 0.0, "forest"), "battle": { "map": "Geonosis", "gamemode": "Galactic Assault" } },
            { "id": "b", "name": "Beta", "owner": "b", "winMultiplier": 0.1, "capital": "b",
              "layout": layout(6.0, 0.0, "desert"), "battle": { "map": "Yavin 4", "gamemode": "Supremacy" } },
            { "id": "c", "name": "Gamma", "owner": "a", "winMultiplier": 0.05,
              "layout": layout(0.0, 6.0, "ocean"), "battle": { "map": "Geonosis", "gamemode": "Galactic Assault" } },
            { "id": "d", "name": "Delta", "owner": "b", "winMultiplier": 0.05,
              "layout": layout(0.0, -6.0, "ice"), "battle": { "map": "Geonosis", "gamemode": "Galactic Assault" } }
        ],
        "lanes": [["a", "b"], ["b", "c"], ["c", "d"]],
        "fleetStart": { "a": "a", "b": "b" },
        "spaceBattle": { "map": "Fondor", "gamemode": "Starfighter Assault" }
    })
}

/// Parses a JSON value as a galaxy file named `test-galaxy`.
fn parse(value: &Value) -> Result<Galaxy, Vec<Issue>> {
    parse_galaxy(&value.to_string(), Some("test-galaxy"), &MapCatalog::shipped())
}

/// Messages of a failed parse.
fn messages(value: &Value) -> Vec<String> {
    parse(value).unwrap_err().iter().map(|issue| issue.message().to_owned()).collect()
}

#[test]
fn minimal_galaxy_is_valid() {
    let galaxy = parse(&minimal()).unwrap();
    assert_eq!(galaxy.planets().len(), 4);
    assert!(galaxy.supports_capitals());
}

#[test]
fn ships_are_built_only_at_a_shipyard_that_covers_the_faction_never_at_a_bare_capital() {
    let mut value = minimal();
    value["planets"][2]["bonuses"] = json!([{ "type": "shipyard", "percent": 10, "factions": ["rebel-alliance"] }]);
    value["planets"][3]["bonuses"] = json!([{ "type": "shipyard", "percent": 10 }]);
    let galaxy = parse(&value).unwrap();
    let world = |id: &str| galaxy.planet(id).unwrap();
    assert_eq!(world("a").capital(), Some(Side::A));
    assert!(!world("a").builds_ships_for("rebel-alliance"), "a capital with no shipyard bonus");
    assert!(world("c").builds_ships_for("rebel-alliance"), "a shipyard for the faction");
    assert!(!world("c").builds_ships_for("galactic-republic"), "a shipyard for another faction");
    assert!(world("d").builds_ships_for("galactic-empire"), "an unscoped shipyard");
    let bare = parse(&minimal()).unwrap();
    assert!(!bare.planet("c").unwrap().builds_ships_for("rebel-alliance"), "a plain world");
}

#[test]
fn multipliers_default_to_one_on_capturable_and_zero_on_waypoints() {
    let mut value = minimal();
    value["planets"].as_array_mut().unwrap().push(json!({
        "id": "w", "name": "Waypoint", "capturable": false, "layout": layout(3.0, 3.0, "rock")
    }));
    value["lanes"].as_array_mut().unwrap().push(json!(["d", "w"]));
    let galaxy = parse(&value).unwrap();
    assert_eq!(galaxy.planet("d").unwrap().loss_multiplier(), 1.0);
    assert_eq!(galaxy.planet("w").unwrap().win_multiplier(), 0.0);
}

#[test]
fn id_must_match_the_file_stem() {
    let mut value = minimal();
    value["id"] = json!("other");
    assert!(messages(&value).contains(&"Galaxy id \"other\" must match file stem \"test-galaxy\"".to_owned()));
}

#[test]
fn rejects_a_non_slug_id() {
    let mut value = minimal();
    value["id"] = json!("Not A Slug");
    assert!(messages(&value).contains(&"Galaxy id must be a kebab-case slug".to_owned()));
}

#[test]
fn rejects_legacy_reward_fields() {
    let mut value = minimal();
    value["planets"][0]["battleReward"] = json!(1);
    assert!(messages(&value)[0].contains("battleReward/lossReward were removed"));
}

#[test]
fn lane_graph_must_connect_every_planet() {
    let mut value = minimal();
    value["lanes"] = json!([["a", "b"], ["c", "d"]]);
    assert!(messages(&value).contains(&"Lane graph must connect every planet".to_owned()));
}

#[test]
fn rejects_self_unknown_and_duplicate_lanes() {
    let mut value = minimal();
    value["lanes"] = json!([["a", "b"], ["b", "a"], ["c", "c"], ["c", "zz"], ["b", "c"], ["c", "d"]]);
    let found = messages(&value);
    assert!(found.contains(&"Duplicate lane between \"b\" and \"a\"".to_owned()));
    assert!(found.contains(&"Lane cannot connect a planet to itself".to_owned()));
    assert!(found.contains(&"Unknown planet \"zz\" in lane".to_owned()));
}

#[test]
fn each_side_must_own_a_planet() {
    let mut value = minimal();
    for index in [1, 3] {
        value["planets"][index]["owner"] = json!("a");
    }
    value["planets"][1]["capital"] = Value::Null;
    let found = messages(&value);
    assert!(found.contains(&"Side b must own at least one planet".to_owned()));
}

#[test]
fn capitals_need_exactly_one_per_side_owned_by_it() {
    let mut value = minimal();
    value["planets"][2]["capital"] = json!("b");
    let found = messages(&value);
    assert!(found.contains(&"Exactly one side b capital planet is required when capitals are used".to_owned()));
}

#[test]
fn waypoints_cannot_carry_owner_or_battle() {
    let mut value = minimal();
    value["planets"].as_array_mut().unwrap().push(json!({
        "id": "w", "name": "Waypoint", "capturable": false, "owner": "a",
        "layout": layout(3.0, 3.0, "rock"), "battle": { "map": "Geonosis", "gamemode": "Galactic Assault" }
    }));
    value["lanes"].as_array_mut().unwrap().push(json!(["d", "w"]));
    let found = messages(&value);
    assert!(found.contains(&"Non-capturable site \"w\" cannot have an owner".to_owned()));
    assert!(found.contains(&"Non-capturable site \"w\" cannot have a battle".to_owned()));
}

#[test]
fn a_waypoint_has_no_look_and_may_have_no_blurb() {
    let mut value = minimal();
    value["planets"].as_array_mut().unwrap().push(json!({
        "id": "w", "name": "Waypoint", "capturable": false, "layout": { "x": 3.0, "z": 3.0, "radius": 0.5 }
    }));
    value["planets"].as_array_mut().unwrap().push(json!({
        "id": "v", "name": "Old waypoint", "capturable": false, "layout": layout(-3.0, -3.0, "rock")
    }));
    value["lanes"].as_array_mut().unwrap().push(json!(["d", "w"]));
    value["lanes"].as_array_mut().unwrap().push(json!(["d", "v"]));
    let galaxy = parse(&value).unwrap();
    let waypoint = galaxy.planet("w").unwrap().layout();
    assert_eq!((waypoint.look, waypoint.blurb.as_str()), (None, ""));
    assert_eq!(galaxy.planet("v").unwrap().layout().look, None, "an old file's waypoint look is dropped");
    assert_eq!(galaxy.planet("d").unwrap().layout().look, Some(Look::Ice));
}

#[test]
fn a_world_needs_a_look_and_a_blurb() {
    let mut value = minimal();
    value["planets"][3]["layout"] = json!({ "x": 0.0, "z": -6.0, "radius": 0.5, "blurb": "" });
    let found = messages(&value);
    assert!(found.contains(&"Planet look is required on a capturable world".to_owned()));
    assert!(found.contains(&"Planet blurb must not be empty".to_owned()));
}

#[test]
fn capturable_planets_need_a_battle() {
    let mut value = minimal();
    value["planets"][3].as_object_mut().unwrap().remove("battle");
    assert!(messages(&value).contains(&"Capturable site \"d\" requires a battle link".to_owned()));
}

#[test]
fn planets_too_close_are_rejected() {
    let mut value = minimal();
    value["planets"][3]["layout"] = layout(0.0, 5.7, "ice");
    assert!(messages(&value).iter().any(|m| m.starts_with("Planets \"c\" and \"d\" are too close")));
}

#[test]
fn unknown_battles_report_the_planet_path() {
    let mut value = minimal();
    value["planets"][2]["battle"] = json!({ "map": "Nowhere", "gamemode": "Galactic Assault" });
    let issues = parse(&value).unwrap_err();
    assert_eq!(issues[0].path(), "planets.2.battle");
}

#[test]
fn neighbors_follow_lanes_both_ways() {
    let galaxy = parse(&minimal()).unwrap();
    let ids: Vec<&str> = galaxy.neighbors("b").into_iter().map(PlanetId::as_str).collect();
    assert_eq!(ids, vec!["a", "c"]);
    assert!(galaxy.adjacent("c", "b"));
    assert!(!galaxy.adjacent("a", "d"));
}

/// Playing factions for matchup tests.
fn factions(a: &str, b: &str) -> PerSide<Slug> {
    PerSide::new(Slug::parse(a).unwrap(), Slug::parse(b).unwrap())
}

#[test]
fn matchup_override_changes_owner_and_fleet_start() {
    let mut value = minimal();
    value["matchups"] = json!({ "rebels@empire": { "planets": { "c": { "owner": "b" } }, "fleetStart": { "a": "c" } } });
    value["planets"][3]["owner"] = json!("a");
    let galaxy = parse(&value).unwrap().for_matchup(&factions("rebels", "empire"));
    assert_eq!(galaxy.planet("c").unwrap().owner(), Some(Side::B));
    assert_eq!(galaxy.fleet_start()[Side::A].as_str(), "c");
}

#[test]
fn reversed_matchup_key_mirrors_the_whole_map() {
    let mut value = minimal();
    value["matchups"] = json!({ "rebels@empire": { "planets": {} } });
    let galaxy = parse(&value).unwrap().for_matchup(&factions("empire", "rebels"));
    assert_eq!(galaxy.planet("a").unwrap().owner(), Some(Side::B));
    assert_eq!(galaxy.planet("a").unwrap().capital(), Some(Side::B));
    assert_eq!(galaxy.fleet_start()[Side::A].as_str(), "b");
}

#[test]
fn no_matching_override_leaves_the_map_unchanged() {
    let galaxy = parse(&minimal()).unwrap();
    assert_eq!(galaxy.for_matchup(&factions("x", "y")).planets(), galaxy.planets());
}

#[test]
fn matchup_override_null_owner_makes_a_planet_neutral() {
    let mut value = minimal();
    value["matchups"] = json!({ "x@y": { "planets": { "c": { "owner": null } } } });
    let galaxy = parse(&value).unwrap().for_matchup(&factions("x", "y"));
    assert_eq!(galaxy.planet("c").unwrap().owner(), None);
}

#[test]
fn matchup_must_keep_each_side_owning_a_planet() {
    let mut value = minimal();
    value["matchups"] = json!({ "x@y": { "planets": { "b": { "owner": "a" }, "d": { "owner": "a" } } } });
    let found = messages(&value);
    assert!(found.contains(&"Matchup \"x@y\" must leave Faction B owning at least one planet".to_owned()));
}

#[test]
fn bonuses_scoped_to_other_factions_drop_out_of_the_match() {
    let mut value = minimal();
    value["planets"][2]["bonuses"] = json!([{ "type": "battle-income", "percent": 10, "factions": ["other"] }, { "type": "battle-income", "percent": 10 }]);
    let galaxy = parse(&value).unwrap().for_matchup(&factions("x", "y"));
    assert_eq!(galaxy.planet("c").unwrap().bonuses().len(), 1);
}

#[test]
fn normalized_galaxy_round_trips_through_serde() {
    let galaxy = parse(&minimal()).unwrap();
    let text = serde_json::to_string(&galaxy).unwrap();
    assert_eq!(serde_json::from_str::<Galaxy>(&text).unwrap(), galaxy);
}

/// The minimal galaxy with Alpha's battle replaced, and an optional galaxy fallback.
fn with_alpha_battle(battle: Value, galaxy_fallback: Option<Value>) -> Galaxy {
    let mut value = minimal();
    value["planets"][0]["battle"] = battle;
    if let Some(fallback) = galaxy_fallback {
        value["fallbackBattle"] = fallback;
    }
    parse(&value).unwrap()
}

/// Coverage problems for `galaxy` with no EraLock.
fn coverage(galaxy: &Galaxy, singleplayer: bool) -> Vec<String> {
    let catalog = MapCatalog::shipped();
    crate::playable::Playable::new(None, &catalog, singleplayer).check_galaxy(galaxy)
}

#[test]
fn a_co_op_only_world_is_refused_for_multiplayer_and_accepted_for_singleplayer() {
    let galaxy = with_alpha_battle(json!({ "map": "Tatooine", "gamemode": "CO-OP Attack" }), None);
    let problems = coverage(&galaxy, false);
    assert_eq!(problems.len(), 1);
    assert!(problems[0].contains("Alpha") && problems[0].contains("singleplayer-only CO-OP"), "{problems:?}");
    assert_eq!(coverage(&galaxy, true), Vec::<String>::new());
}

#[test]
fn a_world_mixing_co_op_with_a_playable_mode_or_with_a_galaxy_fallback_is_fine_in_multiplayer() {
    let mixed = json!({ "options": [
        { "map": "Tatooine", "gamemode": "CO-OP Attack", "weight": 9 },
        { "map": "Tatooine", "gamemode": "Galactic Assault", "weight": 1 }
    ] });
    assert_eq!(coverage(&with_alpha_battle(mixed, None), false), Vec::<String>::new());
    let co_op = json!({ "map": "Tatooine", "gamemode": "CO-OP Attack" });
    let blast = json!({ "map": "Tatooine", "gamemode": "Blast" });
    assert_eq!(coverage(&with_alpha_battle(co_op, Some(blast)), false), Vec::<String>::new());
}

#[test]
fn jumps_count_hyperlanes_from_a_planet() {
    let galaxy = parse(&minimal()).unwrap();
    let jumps = galaxy.jumps_from("a");
    assert_eq!(jumps.get("a"), Some(&0));
    assert_eq!(jumps.get("d"), Some(&3));
    assert!(galaxy.jumps_from("nowhere").is_empty());
}

/// The minimal galaxy with a Clone Wars override that moves the Separatist capital from Beta to Gamma.
fn with_clone_wars_capital() -> Value {
    let mut value = minimal();
    value["matchups"] = json!({
        "galactic-republic@separatist-alliance": {
            "planets": { "c": { "owner": "b", "capital": "b" }, "b": { "capital": null } }
        }
    });
    value
}

/// Capital planet ids of sides `a` and `b` after `a` plays `b`.
fn capitals_for(galaxy: &Galaxy, a: &str, b: &str) -> (Option<String>, Option<String>) {
    let played = galaxy.for_matchup(&factions(a, b));
    let id = |side| played.capital_of(side).map(|planet| planet.id().as_str().to_owned());
    (id(Side::A), id(Side::B))
}

#[test]
fn a_capital_cleared_with_null_parses_and_round_trips() {
    let galaxy = parse(&with_clone_wars_capital()).unwrap();
    let text = serde_json::to_string(&galaxy).unwrap();
    assert!(text.contains("\"capital\":null"), "{text}");
    assert_eq!(serde_json::from_str::<Galaxy>(&text).unwrap(), galaxy);
    assert_eq!(capitals_for(&galaxy, "galactic-republic", "separatist-alliance"), (Some("a".into()), Some("c".into())));
}

#[test]
fn a_faction_inherits_the_capital_of_its_era_matchup() {
    let galaxy = parse(&with_clone_wars_capital()).unwrap();
    // The Separatists take Gamma into any other matchup, on either side; the other faction keeps the base capital.
    assert_eq!(capitals_for(&galaxy, "separatist-alliance", "galactic-empire"), (Some("c".into()), Some("b".into())));
    assert_eq!(capitals_for(&galaxy, "galactic-empire", "separatist-alliance"), (Some("a".into()), Some("c".into())));
    let played = galaxy.for_matchup(&factions("separatist-alliance", "galactic-empire"));
    assert_eq!(played.planet("c").unwrap().owner(), Some(Side::A));
    assert_eq!(played.planets().iter().filter(|planet| planet.capital() == Some(Side::A)).count(), 1);
}

#[test]
fn a_matchup_capital_of_its_own_beats_the_era_capital() {
    let mut value = with_clone_wars_capital();
    value["matchups"]["separatist-alliance@galactic-empire"] =
        json!({ "planets": { "d": { "owner": "a", "capital": "a" }, "a": { "capital": null } } });
    let galaxy = parse(&value).unwrap();
    assert_eq!(capitals_for(&galaxy, "separatist-alliance", "galactic-empire"), (Some("d".into()), Some("b".into())));
}

#[test]
fn a_cleared_capital_keeps_the_era_capital_from_returning() {
    let mut value = with_clone_wars_capital();
    value["matchups"]["separatist-alliance@galactic-empire"] = json!({ "planets": { "c": { "capital": null } } });
    let galaxy = parse(&value).unwrap();
    assert_eq!(capitals_for(&galaxy, "separatist-alliance", "galactic-empire"), (Some("a".into()), Some("b".into())));
}

#[test]
fn the_era_matchup_itself_uses_its_own_capitals() {
    let galaxy = parse(&with_clone_wars_capital()).unwrap();
    assert_eq!(capitals_for(&galaxy, "separatist-alliance", "galactic-republic"), (Some("c".into()), Some("a".into())));
}

#[test]
fn an_inherited_capital_needs_no_partner_in_the_matchup_that_inherits_it() {
    let mut value = with_clone_wars_capital();
    value["planets"][0]["capital"] = Value::Null;
    value["planets"][1]["capital"] = Value::Null;
    value["matchups"]["galactic-republic@separatist-alliance"]["planets"]["a"] = json!({ "capital": "a" });
    value["matchups"]["separatist-alliance@first-order"] = json!({ "planets": { "d": { "owner": "a" } } });
    let galaxy = parse(&value).unwrap();
    assert_eq!(capitals_for(&galaxy, "separatist-alliance", "first-order"), (Some("c".into()), None));
    assert!(!galaxy.supports_capitals_for(&factions("separatist-alliance", "first-order")));
    assert!(galaxy.supports_capitals_for(&factions("galactic-republic", "separatist-alliance")));
}

#[test]
fn a_matchup_naming_two_capitals_for_one_side_is_refused() {
    let mut value = minimal();
    value["matchups"] = json!({ "x@y": { "planets": { "c": { "owner": "a", "capital": "a" }, "d": { "owner": "a", "capital": "a" } } } });
    let found = messages(&value);
    assert!(found.contains(&"Matchup \"x@y\" requires exactly one Faction A capital owned by a".to_owned()), "{found:?}");
}

#[test]
fn a_capital_a_matchup_sets_replaces_the_base_capital_of_that_side() {
    let mut value = minimal();
    value["matchups"] = json!({ "x@y": { "planets": { "c": { "owner": "a", "capital": "a" } } } });
    let galaxy = parse(&value).unwrap();
    assert_eq!(capitals_for(&galaxy, "x", "y"), (Some("c".into()), Some("b".into())));
}

/// `minimal` with stand-ins on `c` for one of its two weighted matches.
fn with_era_fallbacks() -> Value {
    let mut value = minimal();
    value["planets"][2]["battle"] = json!({ "options": [
        { "map": "Geonosis", "gamemode": "Galactic Assault", "weight": 0.5,
          "eraFallbacks": { "ot": { "map": "Hoth", "gamemode": "Blast" }, "sequel": { "map": "Crait", "gamemode": "Blast" } } },
        { "map": "Geonosis", "gamemode": "Supremacy", "weight": 0.5 }
    ] });
    value
}

#[test]
fn era_fallbacks_are_read_off_each_match_and_survive_a_serde_round_trip() {
    let galaxy = parse(&with_era_fallbacks()).unwrap();
    let rows = galaxy.planet("c").unwrap().era_fallbacks();
    let found: Vec<(Era, &str, &str)> =
        rows.iter().map(|row| (row.era, row.backs.mode_name.as_str(), row.battle.map_name.as_str())).collect();
    assert_eq!(found, vec![(Era::Ot, "Galactic Assault", "Hoth"), (Era::Sequel, "Galactic Assault", "Crait")]);
    let again: Galaxy = serde_json::from_str(&serde_json::to_string(&galaxy).unwrap()).unwrap();
    assert_eq!(again, galaxy);
}

#[test]
fn native_maps_play_the_match_named_for_their_era_and_draw_only_the_rest() {
    let catalog = MapCatalog::shipped();
    let worlds = NativeWorlds::shipped(&catalog);
    let remap = NativeRemap::new(Era::Ot, &worlds, &catalog, false, true);
    let galaxy = parse(&with_era_fallbacks()).unwrap().with_native_battles(&remap, &mut ChaCha8Rng::seed_from_u64(2));
    let played = galaxy.planet("c").unwrap();
    let matches: Vec<&MapMode> = played.battle().unwrap().candidates().collect();
    assert_eq!((matches[0].map_name.as_str(), matches[0].mode_name.as_str()), ("Hoth", "Blast"));
    assert!(matches.iter().all(|battle| worlds.is_playable(battle, Era::Ot, true)), "{matches:?}");
    assert!(played.era_fallbacks().is_empty());
}

#[test]
fn a_matching_era_keeps_the_match_and_a_bad_era_fallback_is_rejected() {
    let catalog = MapCatalog::shipped();
    let worlds = NativeWorlds::shipped(&catalog);
    let remap = NativeRemap::new(Era::Prequel, &worlds, &catalog, false, true);
    let parsed = parse(&with_era_fallbacks()).unwrap();
    let kept = parsed.with_native_battles(&remap, &mut ChaCha8Rng::seed_from_u64(2));
    assert_eq!(kept.planet("c").unwrap().battle(), parsed.planet("c").unwrap().battle());
    let mut value = with_era_fallbacks();
    value["planets"][2]["battle"]["options"][0]["eraFallbacks"] = json!({ "old": { "map": "Hoth", "gamemode": "Blast" } });
    assert_eq!(parse(&value).unwrap_err()[0].path(), "planets.2.battle.options.0.eraFallbacks.old");
}
