//! Loads the real shipped galaxies, factions, and catalogs through the public API.
//! Test-only galaxy fixtures (classic, duel, and the unshipped Large, Medium and Small) come from `content/test/galaxies`, never from the shipped list.

use std::fs;
use std::path::{Path, PathBuf};

use gc_content::{Content, ContentFiles, Era, PerSide, Slug, TextFile};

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
    assert_eq!(galaxies, ["classic-expanded", "classic-galaxy"], "Large, Medium and Small are test-only fixtures, not shipped");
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

// Shipped grants of units sold in packs count packs, not spawns, and shipped recruitment centers are percents.
#[test]
fn shipped_unit_grants_count_packs_and_recruitment_centers_are_percents() {
    use gc_content::{Bonus, ItemCategory};
    let content = shipped();
    let in_packs: std::collections::BTreeSet<&str> = content
        .factions()
        .flat_map(|entry| entry.value.items.iter())
        .filter(|item| matches!(item.category, ItemCategory::Reinforcements | ItemCategory::Vehicles))
        .map(|item| item.id.as_str())
        .collect();
    let mut checked = 0;
    for entry in content.galaxies() {
        for planet in entry.value.planets() {
            for bonus in planet.bonuses() {
                if let Bonus::RecruitmentCenter { item, percent, .. } = bonus {
                    assert!(percent.is_some(), "{} {}: {item} recruits by count", entry.value.id(), planet.name());
                }
                if let Bonus::Grant { item, packs, qty, .. } = bonus
                    && in_packs.contains(item.as_str())
                {
                    assert!(packs.is_some() && qty.is_none(), "{} {}: {item} is granted by count", entry.value.id(), planet.name());
                    checked += 1;
                }
            }
        }
    }
    assert!(checked > 0, "arrange: some unit grants");
}

#[test]
fn classic_expanded_has_every_stock_world_and_no_dead_ends() {
    let content = shipped();
    let galaxy = content.galaxy("classic-expanded").unwrap();
    for stock in [
        "hoth", "tatooine", "endor", "yavin", "bespin", "kessel", "naboo", "kashyyyk", "kamino", "scarif", "geonosis", "felucia", "jakku",
        "takodana", "crait", "ajan-kloss", "starkiller-base", "mustafar", "coruscant",
    ] {
        let world = galaxy.planet(stock).unwrap_or_else(|| panic!("missing {stock}"));
        assert!(world.capturable(), "{stock} is capturable");
    }
    for gone in ["death-star-ii", "fondor", "ryloth", "dqar"] {
        assert!(galaxy.planet(gone).is_none(), "{gone} is not a ground world");
    }
    assert!(galaxy.supports_capitals());
    for (a, b) in galaxy.lanes() {
        let world = |id: &str| galaxy.planet(id).unwrap().capturable();
        assert!(!(world(a.as_str()) && world(b.as_str())), "lane {a}-{b} joins two worlds without a junction");
    }
    for planet in galaxy.planets() {
        if !planet.capturable() {
            let worlds = galaxy.neighbors(planet.id().as_str()).into_iter().filter(|id| galaxy.planet(id.as_str()).unwrap().capturable()).count();
            assert!(worlds >= 2, "junction {} joins fewer than two worlds", planet.id());
        }
        let id = planet.id().as_str();
        let neighbors = galaxy.neighbors(id);
        assert!(neighbors.len() >= 2, "{id} is a dead end");
        // Without any one lane, every site must still reach every other (no bridge, so no backtracking).
        let sites: Vec<&str> = galaxy.planets().iter().map(|p| p.id().as_str()).collect();
        for (a, b) in galaxy.lanes() {
            let mut seen = std::collections::BTreeSet::from([sites[0]]);
            let mut stack = vec![sites[0]];
            while let Some(at) = stack.pop() {
                for next in galaxy.neighbors(at) {
                    let cut = (at == a.as_str() && next.as_str() == b.as_str()) || (at == b.as_str() && next.as_str() == a.as_str());
                    if !cut && seen.insert(next.as_str()) {
                        stack.push(next.as_str());
                    }
                }
            }
            assert_eq!(seen.len(), sites.len(), "lane {a}-{b} is a bridge");
        }
    }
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
    for galaxy in ["classic-expanded", "classic-galaxy"] {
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

#[test]
fn every_shipped_match_has_an_era_fallback_wherever_native_maps_would_replace_it() {
    let content = shipped();
    let worlds = content.native_worlds();
    for entry in content.galaxies() {
        for era in Era::ALL {
            for planet in entry.value.planets() {
                let Some(link) = planet.battle() else { continue };
                for battle in link.candidates() {
                    // Space matches are left to the draw, which keeps them in space.
                    if worlds.is_native(battle, era) || ["SpaceBattle", "Mode7"].contains(&battle.mode.as_str()) {
                        continue;
                    }
                    let named = planet
                        .era_fallbacks()
                        .iter()
                        .find(|row| row.era == era && row.backs.map == battle.map && row.backs.mode == battle.mode);
                    let at = format!("{} {} {} {} {era:?}", entry.value.id(), planet.id(), battle.map_name, battle.mode_name);
                    assert!(named.is_some_and(|row| worlds.is_playable(&row.battle, era, true)), "{at}");
                }
            }
        }
    }
}
