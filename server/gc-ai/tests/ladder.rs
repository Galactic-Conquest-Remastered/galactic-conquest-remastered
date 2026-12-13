//! Self-play ladder: each difficulty level must beat the one below it, and padawan must beat the old planner.
//!
//! In `difficulty_ladder` battles are a seeded coin flip, so it measures strategy on the galaxy map only, not shop
//! spending. Under the capital rule a coin-flip race to the capital decides most campaigns, so that setup is
//! reported, not asserted. `modeled_ladder` decides battles by the odds model from both shops (`gc_ai::odds`), so
//! spending counts too, with and without the cruel AI; it reports only.

#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

mod arena;

use std::collections::BTreeMap;

use arena::{Commander, Record, Setup, ai_vs_ai, parallel, play, series};
use gc_content::{PerSide, Side};
use gc_domain::{BotDifficulty, ShopItemView, Viewer};

/// The shipped 20-planet galaxy under the default win rule.
const CLASSIC: Setup = Setup { galaxy: "classic", win: "all-planets", modeled: false, cruel: false, difficulty: "knight" };
/// The 57-world Large galaxy, a test-only fixture since it stopped shipping.
const FULL_GALAXY_LARGE: Setup = Setup { galaxy: "full-galaxy-large", win: "all-planets", modeled: false, cruel: false, difficulty: "knight" };
/// Large with no planet bonuses, for the modeled ladders: on Large the Rebels' free units decide every campaign.
const LARGE_PLAIN: Setup = Setup { galaxy: "full-galaxy-large-plain", ..FULL_GALAXY_LARGE };
/// The classic galaxy under the capital rule.
const CLASSIC_CAPITAL: Setup = Setup { galaxy: "classic", win: "capital", modeled: false, cruel: false, difficulty: "knight" };

const PADAWAN: Commander = Commander::Ai(BotDifficulty::Padawan);
const KNIGHT: Commander = Commander::Ai(BotDifficulty::Knight);
const MASTER: Commander = Commander::Ai(BotDifficulty::Master);

/// Prints one series line for the report.
fn report(name: &str, setup: Setup, record: Record) {
    let Record { wins, losses, draws, finished } = record;
    let battles = match (setup.modeled, setup.cruel) {
        (false, _) => "coin",
        (true, false) => "model",
        (true, true) => "model+cruel",
    };
    println!(
        "{name:<20} {:<17} {:<11} {battles:<11} {wins:>2}-{losses:<2} draws {draws:<2} finished {finished:<2} score {:.2}",
        setup.galaxy,
        setup.win,
        record.score()
    );
}

#[test]
fn knight_beats_the_old_planner_on_the_large_galaxy() {
    let record = series(FULL_GALAXY_LARGE, KNIGHT, Commander::Legacy, 4);
    assert!(record.wins >= 3, "knight vs legacy: {record:?}");
}

#[test]
#[ignore = "long self-play report; run with --release -- --ignored --nocapture"]
fn difficulty_ladder() {
    let games = 40;
    for setup in [CLASSIC, FULL_GALAXY_LARGE, CLASSIC_CAPITAL] {
        let rows = [
            ("knight vs legacy", series(setup, KNIGHT, Commander::Legacy, games)),
            ("padawan vs legacy", series(setup, PADAWAN, Commander::Legacy, games)),
            ("knight vs padawan", series(setup, KNIGHT, PADAWAN, games)),
            ("master vs knight", series(setup, MASTER, KNIGHT, games)),
            ("master vs padawan", series(setup, MASTER, PADAWAN, games)),
        ];
        for (name, record) in rows {
            report(name, setup, record);
            let measured = setup.win == "all-planets";
            assert!(!measured || record.score() > 0.5, "{name} on {setup:?}: {record:?}");
        }
    }
}

#[test]
#[ignore = "long self-play report; run with --release -- --ignored --nocapture"]
fn modeled_ladder() {
    let games = 40;
    for base in [CLASSIC, LARGE_PLAIN] {
        for cruel in [false, true] {
            let setup = Setup { modeled: true, cruel, ..base };
            let rows = [
                ("knight vs padawan", series(setup, KNIGHT, PADAWAN, games)),
                ("master vs knight", series(setup, MASTER, KNIGHT, games)),
                ("master vs padawan", series(setup, MASTER, PADAWAN, games)),
            ];
            for (name, record) in rows {
                report(name, setup, record);
            }
        }
    }
}

#[test]
#[ignore = "long self-play report; run with --release -- --ignored --nocapture"]
fn win_shop_against_the_weighted_shop() {
    let games = 40;
    for base in [CLASSIC, LARGE_PLAIN] {
        for cruel in [false, true] {
            let setup = Setup { modeled: true, cruel, ..base };
            for level in [BotDifficulty::Padawan, BotDifficulty::Knight, BotDifficulty::Master] {
                let name = format!("{level:?} win vs weights").to_lowercase();
                report(&name, setup, series(setup, Commander::WinShop(level), Commander::Ai(level), games));
            }
        }
    }
}

/// Turn ranges the buy mix is split into, as (first, last) turn.
const PHASES: [(u32, u32); 5] = [(1, 5), (6, 10), (11, 20), (21, 40), (41, u32::MAX)];

/// Each shop's buys by game phase on classic with modeled battles: per phase, buys per side per turn played and each
/// category's share, for both shops, plain and cruel, at every level.
#[test]
#[ignore = "slow; run with --ignored --nocapture to see the buy mix over a campaign"]
fn buy_mix_by_phase() {
    let games: u32 = 20;
    let content = support::content();
    let base = Setup { modeled: true, ..CLASSIC };
    let category = categories(base);
    let levels = [("padawan", BotDifficulty::Padawan), ("knight", BotDifficulty::Knight), ("master", BotDifficulty::Master)];
    for (mind, win_shop) in [("weights", false), ("win-chance", true)] {
        for cruel in [false, true] {
            for (name, level) in levels {
                let setup = Setup { cruel, difficulty: name, ..base };
                let commander = if win_shop { Commander::WinShop(level) } else { Commander::Ai(level) };
                let endings = parallel(u64::from(games), |seed| play(setup, seed, PerSide::from_fn(|_| commander), &content));
                for (first, last) in PHASES {
                    let side_turns: u32 = endings.iter().map(|ending| 2 * ending.turns.min(last).saturating_sub(first - 1)).sum();
                    let mut by_category: BTreeMap<&str, u32> = BTreeMap::new();
                    for ending in &endings {
                        for side in Side::BOTH {
                            for (_, item) in ending.buys[side].iter().filter(|(turn, _)| (first..=last).contains(turn)) {
                                *by_category.entry(category.get(item).map_or("?", String::as_str)).or_default() += 1;
                            }
                        }
                    }
                    let total: u32 = by_category.values().sum();
                    let shares: Vec<String> =
                        by_category.iter().map(|(cat, count)| format!("{cat} {:.0}%", 100.0 * f64::from(*count) / f64::from(total.max(1)))).collect();
                    let phase = if last == u32::MAX { format!("{first}+") } else { format!("{first}-{last}") };
                    println!(
                        "{mind:<10} {:<5} {name:<7} turns {phase:<5} buys per side per turn {:.2}: {}",
                        if cruel { "cruel" } else { "plain" },
                        f64::from(total) / f64::from(side_turns.max(1)),
                        shares.join(", ")
                    );
                }
            }
        }
    }
}

/// The shop category of every item either side can buy on `setup`'s galaxy.
fn categories(setup: Setup) -> BTreeMap<String, String> {
    let driver = ai_vs_ai(setup, 0);
    let mut out = BTreeMap::new();
    for side in Side::BOTH {
        let shop = driver.campaign.view(Viewer::Commander(side), driver.now()).shop.expect("a commander sees the shop");
        for item in shop.items {
            let (ShopItemView::Unit { id, category, .. } | ShopItemView::Upgrade { id, category, .. }) = item;
            out.insert(id.as_str().to_owned(), category);
        }
    }
    out
}

#[test]
#[ignore = "long self-play report; run with --release -- --ignored --nocapture"]
fn buy_mix() {
    let games: u32 = 20;
    let content = support::content();
    let base = Setup { modeled: true, ..CLASSIC };
    let category = categories(base);
    let levels = [("padawan", BotDifficulty::Padawan), ("knight", BotDifficulty::Knight), ("master", BotDifficulty::Master)];
    for (mind, win_shop) in [("weights", false), ("win-chance", true)] {
        for cruel in [false, true] {
            for (name, level) in levels {
                let setup = Setup { cruel, difficulty: name, ..base };
                let commander = if win_shop { Commander::WinShop(level) } else { Commander::Ai(level) };
                let mut items: BTreeMap<String, u32> = BTreeMap::new();
                for ending in parallel(u64::from(games), |seed| play(setup, seed, PerSide::from_fn(|_| commander), &content)) {
                    for side in Side::BOTH {
                        for (item, count) in &ending.bought[side] {
                            *items.entry(item.clone()).or_default() += count;
                        }
                    }
                }
                let mut by_category: BTreeMap<&str, u32> = BTreeMap::new();
                for (item, count) in &items {
                    *by_category.entry(category.get(item).map_or("?", String::as_str)).or_default() += count;
                }
                let total: u32 = by_category.values().sum();
                let sides = f64::from(2 * games);
                let shares: Vec<String> = by_category
                    .iter()
                    .map(|(cat, count)| format!("{cat} {:.1} ({:.0}%)", f64::from(*count) / sides, 100.0 * f64::from(*count) / f64::from(total.max(1))))
                    .collect();
                let mut top: Vec<(&String, &u32)> = items.iter().collect();
                top.sort_by(|a, b| b.1.cmp(a.1));
                let top: Vec<String> = top.iter().take(6).map(|(item, count)| format!("{item} {:.1}", f64::from(**count) / sides)).collect();
                println!(
                    "{mind:<10} {:<6} {name:<7} buys per side per game {:.1}: {} | top: {}",
                    if cruel { "cruel" } else { "plain" },
                    f64::from(total) / sides,
                    shares.join(", "),
                    top.join(", ")
                );
            }
        }
    }
}

/// Each reinforcement type's buys per side per game on classic with modeled battles, cheapest first with its pack
/// price, for both shops, plain and cruel, at every level: shows whether the dearer troop packs get bought.
#[test]
#[ignore = "slow; run with --release -- --ignored --nocapture to see the reinforcement mix"]
fn reinforcement_mix() {
    let games: u32 = 20;
    let content = support::content();
    let base = Setup { modeled: true, ..CLASSIC };
    let rows = reinforcement_rows(base);
    let levels = [("padawan", BotDifficulty::Padawan), ("knight", BotDifficulty::Knight), ("master", BotDifficulty::Master)];
    for (mind, win_shop) in [("weights", false), ("win-chance", true)] {
        for cruel in [false, true] {
            for (name, level) in levels {
                let setup = Setup { cruel, difficulty: name, ..base };
                let commander = if win_shop { Commander::WinShop(level) } else { Commander::Ai(level) };
                let mut items: BTreeMap<String, u32> = BTreeMap::new();
                for ending in parallel(u64::from(games), |seed| play(setup, seed, PerSide::from_fn(|_| commander), &content)) {
                    for side in Side::BOTH {
                        for (item, count) in &ending.bought[side] {
                            *items.entry(item.clone()).or_default() += count;
                        }
                    }
                }
                let sides = f64::from(2 * games);
                let mix: Vec<String> =
                    rows.iter().map(|(item, price)| format!("{item}@{price} {:.1}", f64::from(items.get(item).copied().unwrap_or(0)) / sides)).collect();
                println!("{mind:<10} {:<5} {name:<7} {}", if cruel { "cruel" } else { "plain" }, mix.join(", "));
            }
        }
    }
}

/// Every reinforcement row either side can buy on `setup`'s galaxy with its price, cheapest first.
fn reinforcement_rows(setup: Setup) -> Vec<(String, u64)> {
    let driver = ai_vs_ai(setup, 0);
    let mut rows = BTreeMap::new();
    for side in Side::BOTH {
        let shop = driver.campaign.view(Viewer::Commander(side), driver.now()).shop.expect("a commander sees the shop");
        for item in shop.items {
            if let ShopItemView::Unit { id, category, cost, .. } = item
                && category == "reinforcements"
            {
                rows.insert(id.as_str().to_owned(), cost.get());
            }
        }
    }
    let mut rows: Vec<(String, u64)> = rows.into_iter().collect();
    rows.sort_by_key(|(item, price)| (*price, item.clone()));
    rows
}

/// Battles each level starts per side per turn in self-play with modeled battles, on classic and the large plain
/// galaxy: shows whether a change makes the AI attack less.
#[test]
#[ignore = "slow; run with --release -- --ignored --nocapture to see how often each level attacks"]
fn attacks_per_turn() {
    let games: u32 = 40;
    let content = support::content();
    let levels = [("padawan", BotDifficulty::Padawan), ("knight", BotDifficulty::Knight), ("master", BotDifficulty::Master)];
    for base in [CLASSIC, LARGE_PLAIN] {
        for (name, level) in levels {
            let setup = Setup { modeled: true, difficulty: name, ..base };
            let endings = parallel(u64::from(games), |seed| play(setup, seed, PerSide::from_fn(|_| Commander::Ai(level)), &content));
            let attacks: u32 = endings.iter().map(|ending| ending.attacks[Side::A] + ending.attacks[Side::B]).sum();
            let side_turns: u32 = endings.iter().map(|ending| 2 * ending.turns).sum();
            let turns: u32 = endings.iter().map(|ending| ending.turns).sum();
            println!(
                "{:<24} {name:<7} attacks per side per turn {:.3}, turns per campaign {:.1}",
                setup.galaxy,
                f64::from(attacks) / f64::from(side_turns.max(1)),
                f64::from(turns) / f64::from(games)
            );
        }
    }
}
