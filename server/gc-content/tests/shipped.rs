//! Loads the real shipped galaxies, factions, and catalogs through the public API.
//! Test-only galaxy fixtures (classic, duel) come from `content/test/galaxies`, never from the shipped list.

use std::fs;
use std::path::{Path, PathBuf};

use gc_content::{Content, ContentFiles, PerSide, Slug, TextFile};

/// The repository's built-in content directory for `kind` (`galaxies` or `factions`).
fn builtin_dir(kind: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content").join(kind)
}

/// Reads every file in a directory as a [`TextFile`].
fn read_dir(dir: &Path) -> Vec<TextFile> {
    fs::read_dir(dir)
        .unwrap()
        .map(|entry| {
            let path = entry.unwrap().path();
            TextFile { name: path.file_name().unwrap().to_string_lossy().into_owned(), text: fs::read_to_string(&path).unwrap() }
        })
        .collect()
}

/// The test-only galaxy fixtures (classic, duel).
fn test_galaxies() -> Vec<TextFile> {
    read_dir(&Path::new(env!("CARGO_MANIFEST_DIR")).join("../../content/test/galaxies"))
}

/// Loads the shipped content library.
fn shipped() -> Content {
    let factions = builtin_dir("factions");
    let read = |name: &str| fs::read_to_string(factions.join(name)).unwrap();
    Content::load(&ContentFiles {
        builtin_galaxies: read_dir(&builtin_dir("galaxies")),
        builtin_factions: read_dir(&factions),
        shop_rules: read("shop-rules.json"),
        weapon_tiers: read("weapon-tiers.json"),
        unlock_tiers: read("unlock-tiers.json"),
        ..ContentFiles::default()
    })
    .unwrap()
}

/// Loads the shipped library plus the test-only fixtures, with optional user galaxy files on top.
fn with_test_galaxies(user_galaxies: Vec<TextFile>) -> Content {
    let factions = builtin_dir("factions");
    let read = |name: &str| fs::read_to_string(factions.join(name)).unwrap();
    let mut builtin_galaxies = read_dir(&builtin_dir("galaxies"));
    builtin_galaxies.extend(test_galaxies());
    Content::load(&ContentFiles {
        builtin_galaxies,
        user_galaxies,
        builtin_factions: read_dir(&factions),
        shop_rules: read("shop-rules.json"),
        weapon_tiers: read("weapon-tiers.json"),
        unlock_tiers: read("unlock-tiers.json"),
        ..ContentFiles::default()
    })
    .unwrap()
}

#[test]
fn every_shipped_galaxy_and_faction_loads() {
    let content = shipped();
    let galaxies: Vec<&str> = content.galaxies().map(|entry| entry.value.id().as_str()).collect();
    assert_eq!(galaxies, ["classic-galaxy", "full-galaxy-large", "full-galaxy-medium", "full-galaxy-small"]);
    assert_eq!(content.factions().count(), 6);
    assert_eq!(content.skipped(), &[]);
}

#[test]
fn a_hero_shared_across_eras_is_the_same_hero_in_every_catalog() {
    let content = shipped();
    let mut heroes: std::collections::BTreeMap<&str, Vec<(&str, &str, &[String])>> = std::collections::BTreeMap::new();
    for faction in content.factions().map(|entry| &entry.value) {
        for item in faction.items.iter().filter(|item| item.category == gc_content::ItemCategory::Heroes) {
            heroes.entry(item.id.as_str()).or_default().push((faction.id.as_str(), &item.name, item.kits()));
        }
    }
    for (id, rows) in &heroes {
        let (_, name, kits) = rows[0];
        assert!(rows.iter().all(|row| row.1 == name && row.2 == kits), "hero {id} differs across catalogs: {rows:?}");
    }
    let mut yoda: Vec<&str> = heroes["yoda"].iter().map(|row| row.0).collect();
    yoda.sort_unstable();
    assert_eq!(yoda, ["galactic-republic", "rebel-alliance"]);
}

// Reinforcement and vehicle ids are unique across shipped factions, so costs and planet bonuses never hit another faction's unit.
#[test]
fn shipped_reinforcement_and_vehicle_ids_are_unique_across_factions() {
    let content = shipped();
    let mut owner: std::collections::BTreeMap<&str, &str> = std::collections::BTreeMap::new();
    for faction in content.factions().map(|entry| &entry.value) {
        for item in faction.items.iter().filter(|item| item.category != gc_content::ItemCategory::Heroes) {
            if let Some(first) = owner.insert(item.id.as_str(), faction.id.as_str()) {
                panic!("item id {} is in both {first} and {}", item.id, faction.id);
            }
        }
    }
}

#[test]
fn the_shipped_large_galaxy_has_its_planets_and_the_stock_worlds() {
    let content = shipped();
    let galaxy = content.galaxy("full-galaxy-large").unwrap();
    assert_eq!(galaxy.name(), "Large");
    assert_eq!(galaxy.planets().len(), 57);
    for stock in ["endor", "kashyyyk", "geonosis", "felucia", "bespin", "kessel", "ajan-kloss", "ilum"] {
        assert!(galaxy.planet(stock).is_some(), "missing {stock}");
    }
    for neutral in ["dagobah", "trandosha", "hapes", "dathomir", "mon-cala"] {
        let world = galaxy.planet(neutral).unwrap_or_else(|| panic!("missing {neutral}"));
        assert!(world.capturable(), "{neutral} is capturable");
        assert_eq!(world.owner(), None, "{neutral} starts neutral");
    }
    let yavin = galaxy.planet("yavin").unwrap();
    assert!(yavin.capturable());
    assert_eq!(yavin.owner(), Some(gc_content::Side::A));
}

#[test]
fn shipped_balance_ladders_match_the_shop_rules() {
    let content = shipped();
    assert_eq!(content.check_ladders(content.balance()), Vec::new());
}

#[test]
fn every_shipped_galaxy_supports_every_shipped_era_lock_pair() {
    let content = shipped();
    for lock in content.era_locks().all() {
        for galaxy in content.galaxies() {
            for singleplayer in [false, true] {
                let rules = gc_content::Playable::new(Some(lock), content.maps(), singleplayer);
                let problems = rules.check_galaxy(&galaxy.value);
                assert!(problems.is_empty(), "{} with {} (singleplayer {singleplayer}): {problems:?}", galaxy.value.id(), lock.id);
            }
        }
    }
}

#[test]
fn user_galaxy_with_a_builtin_id_replaces_it() {
    let text = test_galaxies().into_iter().find(|file| file.name == "classic.galaxy.json").unwrap().text;
    let mut renamed: serde_json::Value = serde_json::from_str(&text).unwrap();
    renamed["name"] = "Edited Classic".into();
    let content = with_test_galaxies(vec![TextFile { name: "classic.galaxy.json".into(), text: renamed.to_string() }]);
    assert!(content.skipped().is_empty(), "{:?}", content.skipped());
    assert_eq!(content.galaxy("classic").unwrap().name(), "Edited Classic");
}

#[test]
fn classic_supports_capitals_for_rebels_against_the_empire() {
    let content = with_test_galaxies(Vec::new());
    let factions = PerSide::new(Slug::parse("rebel-alliance").unwrap(), Slug::parse("galactic-empire").unwrap());
    assert!(content.galaxy("classic").unwrap().supports_capitals_for(&factions));
}

// The Republic fields Wookiee Warriors in the stock game (Prequel Light special lists), so it sells them with the Rebel kits.
#[test]
fn the_republic_sells_wookiee_warriors_and_gets_the_rebel_wookiee_planet_bonuses() {
    let content = shipped();
    let item = |faction: &str, id: &str| content.faction(faction).unwrap().items.iter().find(|item| item.id.as_str() == id).cloned();
    let republic = item("galactic-republic", "republic-wookiee-warrior").expect("the Republic sells Wookiee Warriors");
    let rebel = item("rebel-alliance", "rebel-wookiee-warrior").expect("the Rebels sell Wookiee Warriors");
    assert_eq!(republic.category, gc_content::ItemCategory::Reinforcements);
    assert_eq!(republic.kits(), rebel.kits(), "both factions spawn the same stock kit");
    let scoped = |bonus: &gc_content::Bonus, faction: &str, id: &str| {
        let item = match bonus {
            gc_content::Bonus::Grant { item, .. } | gc_content::Bonus::ShopDiscount { item, .. } => Some(item.as_str()),
            _ => None,
        };
        item == Some(id) && bonus.factions().is_some_and(|list| list.iter().any(|slug| slug.as_str() == faction))
    };
    for galaxy in ["classic-galaxy", "full-galaxy-large", "full-galaxy-medium", "full-galaxy-small"] {
        for planet in content.galaxy(galaxy).unwrap().planets() {
            let rebel_rows = planet.bonuses().iter().filter(|bonus| scoped(bonus, "rebel-alliance", "rebel-wookiee-warrior")).count();
            let republic_rows = planet.bonuses().iter().filter(|bonus| scoped(bonus, "galactic-republic", "republic-wookiee-warrior")).count();
            assert_eq!(republic_rows, rebel_rows, "{galaxy}/{}: Republic Wookiee rows match the Rebel ones", planet.id());
        }
    }
}

/// The Resistance sells the First Order AT-ST kit as its own vehicle row.
#[test]
fn the_resistance_roster_has_an_at_st_on_the_first_order_kits() {
    let content = shipped();
    let faction_kits = |faction: &str, item: &str| -> Vec<String> {
        let faction = content.factions().map(|entry| &entry.value).find(|f| f.id.as_str() == faction).unwrap();
        faction.items.iter().find(|i| i.id.as_str() == item).unwrap().kits().to_vec()
    };
    assert_eq!(faction_kits("resistance", "resistance-at-st"), faction_kits("first-order", "first-order-at-st"));
}
