//! Content checks from the 2026-11-25 review: the decided behavior, so they fail until the fixes land.

use std::fs;
use std::path::{Path, PathBuf};

use gc_content::{Content, ContentFiles, MapCatalog, TextFile, parse_faction, parse_link, parse_shop_rules};
use serde_json::{Value, json};

/// The repository's built-in factions directory.
fn factions_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/factions")
}

/// Every shipped faction file as (name, JSON).
fn faction_files() -> Vec<(String, Value)> {
    let mut files: Vec<(String, Value)> = fs::read_dir(factions_dir())
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| path.to_string_lossy().ends_with(".faction.json"))
        .map(|path| (path.file_name().unwrap().to_string_lossy().into_owned(), serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap()))
        .collect();
    files.sort_by(|left, right| left.0.cmp(&right.0));
    files
}

/// A shipped content data file's text.
fn read(name: &str) -> String {
    fs::read_to_string(factions_dir().join(name)).unwrap()
}

/// Loads the shipped factions with the given shop-rules text.
fn load_with_shop_rules(shop_rules: String) -> Result<Content, gc_content::ContentError> {
    let builtin_factions = faction_files().into_iter().map(|(name, value)| TextFile { name, text: value.to_string() }).collect();
    Content::load(&ContentFiles {
        builtin_factions,
        shop_rules,
        weapon_tiers: read("weapon-tiers.json"),
        unlock_tiers: read("unlock-tiers.json"),
        ..ContentFiles::default()
    })
}

#[test]
/// A misspelled key in a faction file is refused instead of silently ignored.
fn a_faction_file_with_an_unknown_key_is_refused() {
    let (name, mut faction) = faction_files().remove(0);
    faction["items"][0]["kyber"]["kitz"] = json!(["Gameplay/Kits/Typo"]);
    let stem = name.trim_end_matches(".faction.json");
    assert!(parse_faction(&faction.to_string(), Some(stem)).is_err(), "unknown key accepted in {name}");
}

/// The shipped shop rules with one tiered upgrade's rungs edited by `edit`.
fn shop_rules_with(id: &str, edit: impl FnOnce(&mut Value)) -> String {
    let mut rules: Value = serde_json::from_str(&read("shop-rules.json")).unwrap();
    let upgrade = rules["tiered"].as_array_mut().unwrap().iter_mut().find(|row| row["id"] == id).unwrap();
    edit(upgrade);
    rules.to_string()
}

#[test]
/// A gun-tier rung whose label is not a number is refused (a bad label would revoke every gun).
fn a_non_numeric_gun_tier_label_is_refused() {
    let text = shop_rules_with("gun-tier", |upgrade| upgrade["tiers"][2]["label"] = json!("two"));
    assert!(parse_shop_rules(&text).is_err(), "gun-tier label \"two\" accepted");
}

#[test]
/// gun-attachments labels must be numbers too.
fn a_non_numeric_gun_attachments_label_is_refused() {
    let text = shop_rules_with("gun-attachments", |upgrade| upgrade["tiers"][1]["label"] = json!("one"));
    assert!(parse_shop_rules(&text).is_err(), "gun-attachments label \"one\" accepted");
}

#[test]
/// The gun-tier ladder has one rung per weapon tier plus the default gun.
fn a_gun_tier_ladder_that_does_not_match_the_weapon_tiers_is_refused() {
    let text = shop_rules_with("gun-tier", |upgrade| {
        upgrade["tiers"].as_array_mut().unwrap().pop();
    });
    assert!(load_with_shop_rules(text).is_err(), "gun-tier with fewer rungs than weapon-tiers.json accepted");
}

#[test]
/// A balance ladder whose upgrade is missing from shop-rules is reported, not skipped.
fn a_balance_ladder_with_no_shop_upgrade_is_reported() {
    let mut rules: Value = serde_json::from_str(&read("shop-rules.json")).unwrap();
    rules["tiered"].as_array_mut().unwrap().retain(|row| row["id"] != "star-level");
    let Ok(content) = load_with_shop_rules(rules.to_string()) else { return };
    assert!(!content.check_ladders(content.balance()).is_empty(), "a ladder with no shop upgrade was skipped");
}

/// A normalized weighted link over Hoth and Tatooine with the given weights.
fn normalized(weights: [f64; 2], same_battle: bool) -> Value {
    let plain = json!({"options": [
        {"map": "Hoth", "gamemode": "Galactic Assault", "weight": 1},
        {"map": "Tatooine", "gamemode": "Galactic Assault", "weight": 1}
    ]});
    let mut value = serde_json::to_value(parse_link(&plain, &MapCatalog::shipped(), "").unwrap()).unwrap();
    let options = value["options"].as_array_mut().unwrap();
    options[0]["weight"] = json!(weights[0]);
    options[1]["weight"] = json!(weights[1]);
    if same_battle {
        let mut copy = options[0].clone();
        copy["weight"] = json!(weights[1]);
        options[1] = copy;
    }
    value
}

#[test]
/// The normalized weighted form refuses zero and negative weights, like the plain form.
fn the_normalized_weighted_form_refuses_non_positive_weights() {
    for weights in [[0.0, 1.0], [-1.0, 1.0]] {
        assert!(parse_link(&normalized(weights, false), &MapCatalog::shipped(), "").is_err(), "weights {weights:?} accepted");
    }
}

#[test]
/// The normalized weighted form refuses duplicate options, like the plain form.
fn the_normalized_weighted_form_refuses_duplicate_options() {
    assert!(parse_link(&normalized([1.0, 1.0], true), &MapCatalog::shipped(), "").is_err(), "duplicate options accepted");
}
