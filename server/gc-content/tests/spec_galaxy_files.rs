//! Ported spec (server/src/galaxy/galaxyFiles.spec): which galaxy files are valid content.

use std::path::Path;

use gc_content::{MapCatalog, parse_galaxy};
use serde_json::{Value, json};

/// The spec line galaxy as JSON.
fn line() -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../gc-domain/tests/galaxies/spec-line.galaxy.json");
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}

/// The planet row with `id`.
fn planet<'a>(galaxy: &'a mut Value, id: &str) -> &'a mut Value {
    galaxy["planets"].as_array_mut().unwrap().iter_mut().find(|row| row["id"] == id).unwrap()
}

/// One labelled change to the spec galaxy.
type Mutation = (&'static str, Box<dyn Fn(&mut Value)>);

/// True when the galaxy parses under file stem `stem`.
fn valid(galaxy: &Value, stem: &str) -> bool {
    parse_galaxy(&galaxy.to_string(), Some(stem), &MapCatalog::shipped()).is_ok()
}

#[test]
fn the_spec_line_galaxy_is_valid() {
    assert!(valid(&line(), "spec-line"));
}

#[test]
fn each_broken_rule_makes_the_galaxy_invalid() {
    let mutations: Vec<Mutation> = vec![
        ("a duplicate planet id", Box::new(|g| {
            let copy = planet(g, "a2").clone();
            g["planets"].as_array_mut().unwrap().push(copy);
        })),
        ("a lane to an unknown planet", Box::new(|g| g["lanes"].as_array_mut().unwrap().push(json!(["a2", "nowhere"])))),
        ("a self lane", Box::new(|g| g["lanes"].as_array_mut().unwrap().push(json!(["a2", "a2"])))),
        ("a duplicate lane", Box::new(|g| g["lanes"].as_array_mut().unwrap().push(json!(["a2", "acap"])))),
        ("an unreachable planet", Box::new(|g| g["lanes"].as_array_mut().unwrap().retain(|lane| !lane.as_array().unwrap().contains(&json!("w1"))))),
        ("one capital", Box::new(|g| {
            planet(g, "bcap").as_object_mut().unwrap().remove("capital");
        })),
        ("two capitals for a", Box::new(|g| planet(g, "a2")["capital"] = json!("a"))),
        ("a capital owned by the other side", Box::new(|g| planet(g, "acap")["owner"] = json!("b"))),
        ("an owned waypoint", Box::new(|g| planet(g, "w1")["owner"] = json!("a"))),
        ("a waypoint with a battle", Box::new(|g| planet(g, "w1")["battle"] = json!({ "map": "Hoth", "gamemode": "Galactic Assault" }))),
        ("a waypoint with bonuses", Box::new(|g| planet(g, "w1")["bonuses"] = json!([{ "type": "battle-income", "percent": 10 }]))),
        ("a capturable world without a battle", Box::new(|g| {
            planet(g, "n1").as_object_mut().unwrap().remove("battle");
        })),
        ("an unknown fleet start", Box::new(|g| g["fleetStart"]["a"] = json!("nowhere"))),
        ("a discount over 100", Box::new(|g| planet(g, "a2")["bonuses"] = json!([{ "type": "shop-discount", "itemId": "rebel-rocket-trooper", "percent": 101 }]))),
        ("a discount of 0", Box::new(|g| planet(g, "a2")["bonuses"] = json!([{ "type": "shop-discount", "itemId": "rebel-rocket-trooper", "percent": 0 }]))),
        ("a non-slug bonus item", Box::new(|g| planet(g, "a2")["bonuses"] = json!([{ "type": "unlock", "itemId": "Luke Skywalker" }]))),
        ("a grant of 0", Box::new(|g| planet(g, "a2")["bonuses"] = json!([{ "type": "grant", "itemId": "rebel-rocket-trooper", "qty": 0 }]))),
        ("an unknown bonus type", Box::new(|g| planet(g, "a2")["bonuses"] = json!([{ "type": "free-money" }]))),
        ("an extra bonus key", Box::new(|g| planet(g, "a2")["bonuses"] = json!([{ "type": "battle-income", "percent": 10, "credits": 90 }]))),
        ("a retired prosperous bonus", Box::new(|g| planet(g, "a2")["bonuses"] = json!([{ "type": "prosperous" }]))),
        ("a battle income of 0", Box::new(|g| planet(g, "a2")["bonuses"] = json!([{ "type": "battle-income", "percent": 0 }]))),
        ("a shipyard over 100", Box::new(|g| planet(g, "a2")["bonuses"] = json!([{ "type": "shipyard", "percent": 101 }]))),
        ("a trade hub of 0 units", Box::new(|g| planet(g, "a2")["bonuses"] = json!([{ "type": "trade-hub", "units": 0 }]))),
        ("a recruitment center of 101 percent", Box::new(|g| planet(g, "a2")["bonuses"] = json!([{ "type": "recruitment-center", "itemId": "rebel-rocket-trooper", "percent": 101 }]))),
        ("a recruitment center with percent and amount", Box::new(|g| planet(g, "a2")["bonuses"] = json!([{ "type": "recruitment-center", "itemId": "rebel-rocket-trooper", "percent": 25, "amount": 2 }]))),
        ("a recruitment center of 0", Box::new(|g| planet(g, "a2")["bonuses"] = json!([{ "type": "recruitment-center", "itemId": "rebel-rocket-trooper", "amount": 0 }]))),
    ];
    for (label, mutate) in mutations {
        let mut galaxy = line();
        mutate(&mut galaxy);
        assert!(!valid(&galaxy, "spec-line"), "{label} was accepted");
    }
}

#[test]
fn a_galaxy_whose_id_does_not_match_its_file_name_is_invalid() {
    assert!(!valid(&line(), "other-name"));
}

#[test]
fn a_galaxy_with_no_capitals_at_all_is_valid() {
    let mut galaxy = line();
    for row in galaxy["planets"].as_array_mut().unwrap() {
        row.as_object_mut().unwrap().remove("capital");
    }
    assert!(valid(&galaxy, "spec-line"));
}
