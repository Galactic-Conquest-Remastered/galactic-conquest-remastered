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
use std::fmt::Write as _;

use arena::{Commander, Edge, Record, Setup, ai_vs_ai, parallel, play, play_paid, play_with, series};
use gc_content::{PerSide, Side};
use gc_domain::{AI_CREDIT_PERCENT, BotDifficulty, CRUEL_AI_CREDIT_PERCENT, ShopItemView, Viewer};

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

/// Each side's income by game phase on classic with modeled battles: per phase, credits earned per side per turn
/// played, split by source, and the mean treasury at the start of planning, plain and cruel, at every level.
#[test]
#[ignore = "long self-play report; run with --release -- --ignored --nocapture"]
fn income_by_phase() {
    let games: u32 = 20;
    let content = support::content();
    let base = Setup { modeled: true, ..CLASSIC };
    print_unit_prices(base);
    let levels = [("padawan", BotDifficulty::Padawan), ("knight", BotDifficulty::Knight), ("master", BotDifficulty::Master)];
    for cruel in [false, true] {
        for (name, level) in levels {
            let setup = Setup { cruel, difficulty: name, ..base };
            let endings = parallel(u64::from(games), |seed| play(setup, seed, PerSide::from_fn(|_| Commander::Ai(level)), &content));
            for (first, last) in PHASES {
                let within = |turn: u32| (first..=last).contains(&turn);
                let side_turns: u32 = endings.iter().map(|ending| 2 * ending.turns.min(last).saturating_sub(first - 1)).sum();
                let mut by_source: BTreeMap<String, u64> = BTreeMap::new();
                let (mut held, mut samples) = (0_u64, 0_u64);
                for ending in &endings {
                    for side in Side::BOTH {
                        for (_, source, amount) in ending.earned[side].iter().filter(|(turn, _, _)| within(*turn)) {
                            *by_source.entry(format!("{source:?}")).or_default() += amount;
                        }
                        for (_, credits) in ending.treasury[side].iter().enumerate().filter(|(index, _)| within(u32::try_from(*index).unwrap_or(u32::MAX) + 1)) {
                            held += credits;
                            samples += 1;
                        }
                    }
                }
                #[expect(clippy::cast_precision_loss, reason = "report totals are far below 2^52")]
                let per_turn = |credits: u64| credits as f64 / f64::from(side_turns.max(1));
                let total: u64 = by_source.values().sum();
                let sources: Vec<String> = by_source.iter().map(|(source, credits)| format!("{source} {:.0}", per_turn(*credits))).collect();
                let phase = if last == u32::MAX { format!("{first}+") } else { format!("{first}-{last}") };
                #[expect(clippy::cast_precision_loss, reason = "report totals are far below 2^52")]
                let treasury = held as f64 / samples.max(1) as f64;
                println!(
                    "{:<5} {name:<7} turns {phase:<5} earned per side per turn {:>5.0} (treasury {treasury:>5.0}): {}",
                    if cruel { "cruel" } else { "plain" },
                    per_turn(total),
                    sources.join(", ")
                );
            }
        }
    }
}

/// A losing AI's economy: master against a stand-in player, also master, that wins every battle with a fixed chance
/// (`GC_PLAYER_WIN_CHANCE`, default [`PLAYER_WIN_CHANCE`]), the way a human outplays bots, on classic, sides swapped
/// every game, under the shipped balance, a higher loss reward, a defence reward, the AI side's prices halved, and
/// mixes of them. Per row: the AI's campaign share and battle wins, each side's credits per turn, the AI's buys per
/// turn and category shares, and heroes each side bought per 100 turns.
#[test]
#[ignore = "long self-play report; run with --release -- --ignored --nocapture"]
fn losing_ai_economy() {
    let games: u64 = 40;
    let content = support::content();
    let setup = Setup { modeled: true, ..CLASSIC };
    let category = categories(setup);
    let shipped: serde_json::Value = serde_json::from_str(include_str!("../../gc-content/data/default.gameplay.json")).expect("shipped gameplay parses");
    let factions = {
        let driver = ai_vs_ai(setup, 0);
        let view = driver.campaign.view(Viewer::Commander(Side::A), driver.now());
        PerSide::from_fn(|side| view.factions[side].id.as_str().to_owned())
    };
    let ai_side = |seed: u64| if seed.is_multiple_of(2) { Side::A } else { Side::B };
    print_price_ratio(setup, &factions[Side::A], &halved_prices(&shipped));
    let player_wins = std::env::var("GC_PLAYER_WIN_CHANCE").ok().and_then(|text| text.parse().ok()).unwrap_or(PLAYER_WIN_CHANCE);
    println!("the player wins each battle with chance {player_wins}");
    let variants: [(&str, f64, f64, bool); 7] = [
        ("shipped", 0.2, 0.0, false),
        ("loss 0.4", 0.4, 0.0, false),
        ("loss 0.5", 0.5, 0.0, false),
        ("defence 0.5", 0.2, 0.5, false),
        ("defence 0.5 + loss 0.4", 0.4, 0.5, false),
        ("ai prices 0.5", 0.2, 0.0, true),
        ("loss 0.5 + prices 0.5", 0.5, 0.0, true),
    ];
    for (level_name, level) in [("master", MASTER)] {
        for (name, loss, defend, cheap) in variants {
            let endings = parallel(games, |seed| {
                let ai = ai_side(seed);
                let mut gameplay = serde_json::json!({ "lossReward": loss, "defendReward": defend });
                if cheap {
                    gameplay["factionDefaults"] = serde_json::json!({ factions[ai].clone(): halved_prices(&shipped) });
                }
                let commanders = PerSide::from_fn(|side| if side == ai { level } else { MASTER });
                play_with(setup, seed, commanders, &content, &gameplay, Some(Edge::Fixed(ai.opponent(), player_wins)))
            });
            let (mut ai_share, mut side_turns) = (0.0, 0_u32);
            let mut earned = [0_u64; 2];
            let mut heroes = [0_u32; 2];
            let (mut battles, mut battles_won) = (0_u32, 0_u32);
            let mut ai_buys: BTreeMap<&str, u32> = BTreeMap::new();
            for (seed, ending) in (0..games).zip(&endings) {
                let ai = ai_side(seed);
                ai_share += match ending.winner {
                    Some(winner) if winner == ai => 1.0,
                    Some(_) => 0.0,
                    None => 0.5,
                };
                side_turns += ending.turns;
                battles += ending.attacks[Side::A] + ending.attacks[Side::B];
                battles_won += ending.battles_won[ai];
                for side in Side::BOTH {
                    let who = usize::from(side != ai);
                    earned[who] += ending.earned[side].iter().map(|(_, _, credits)| credits).sum::<u64>();
                    for (_, item) in &ending.buys[side] {
                        let cat = category.get(item).map_or("?", String::as_str);
                        if cat == "heroes" {
                            heroes[who] += 1;
                        }
                        if side == ai {
                            *ai_buys.entry(cat).or_default() += 1;
                        }
                    }
                }
            }
            let turns = f64::from(side_turns.max(1));
            #[expect(clippy::cast_precision_loss, reason = "report totals are far below 2^52")]
            let per_turn = |credits: u64| credits as f64 / turns;
            let buys: u32 = ai_buys.values().sum();
            let shares: Vec<String> =
                ai_buys.iter().map(|(cat, count)| format!("{cat} {:.0}%", 100.0 * f64::from(*count) / f64::from(buys.max(1)))).collect();
            #[expect(clippy::cast_precision_loss, reason = "game counts are tiny")]
            let share = ai_share / games as f64;
            println!(
                "{level_name:<7} {name:<22} ai campaigns {share:.2} ({:.0} turns) battles {:.2}; earned/turn ai {:>4.0} player {:>4.0}; ai buys/turn {:.2} ({}); heroes/100 turns ai {:.1} player {:.1}",
                turns / f64::from(u32::try_from(games).unwrap_or(u32::MAX)),
                f64::from(battles_won) / f64::from(battles.max(1)),
                per_turn(earned[0]),
                per_turn(earned[1]),
                f64::from(buys) / turns,
                shares.join(", "),
                100.0 * f64::from(heroes[0]) / turns,
                100.0 * f64::from(heroes[1]) / turns,
            );
        }
    }
}

/// Troop stock the AI holds by game phase: master against master on classic with modeled battles, 40 games, plain
/// and cruel.
/// Per phase, at the start of planning: reinforcement spawns in stock in all, the most of one unit, and how many
/// units hold at least one spawn.
#[test]
#[ignore = "long self-play report; run with --release -- --ignored --nocapture"]
fn troop_stock_by_phase() {
    let content = support::content();
    for cruel in [false, true] {
        let setup = Setup { modeled: true, cruel, difficulty: "master", ..CLASSIC };
        let endings = parallel(40, |seed| play(setup, seed, PerSide::from_fn(|_| MASTER), &content));
        for (first, last) in PHASES {
            let (mut total, mut top, mut kinds, mut samples) = (0_u64, 0_u64, 0_u64, 0_u64);
            for ending in &endings {
                for side in Side::BOTH {
                    let skip = usize::try_from(first - 1).unwrap_or(0);
                    let take = usize::try_from(last.saturating_sub(first) + 1).unwrap_or(usize::MAX);
                    for stock in ending.troops[side].iter().skip(skip).take(take) {
                        total += stock.values().map(|spawns| u64::from(*spawns)).sum::<u64>();
                        top += stock.values().copied().max().map_or(0, u64::from);
                        kinds += stock.values().filter(|spawns| **spawns > 0).count() as u64;
                        samples += 1;
                    }
                }
            }
            #[expect(clippy::cast_precision_loss, reason = "report totals are far below 2^52")]
            let mean = |sum: u64| sum as f64 / samples.max(1) as f64;
            let phase = if last == u32::MAX { format!("{first}+") } else { format!("{first}-{last}") };
            println!("{} turns {phase:<5} troop spawns in stock {:>5.1}, most of one unit {:>5.1}, units stocked {:.1}", if cruel { "cruel" } else { "plain" }, mean(total), mean(top), mean(kinds));
        }
    }
}

/// A rich AI against the stand-in player: master against master on classic with modeled battles, 40 games, the
/// player winning each battle with a fixed chance (0.85, then 0.70; the shops cannot change a result) or with its odds
/// ratio raised so it wins that share of even battles (the shops still count), and the AI's faction earning 1 to 5
/// times what the player earns (faction overrides through [`paid`], since both arena sides are AI sides and earn the
/// AI credit percent; neutral conquests scale with the rewards). With `GC_RICH_AI_CSV` set, it also writes there what the AI side holds by category
/// after shopping on each turn (spawns in stock, upgrade rungs owned), the median over the games still running, and to
/// `GC_RICH_AI_CSV` with `-lost` before `.csv` the AI side's mean spawns lost per battle by unit category.
#[test]
#[ignore = "long self-play report; run with --release -- --ignored --nocapture"]
fn rich_ai() {
    let games: u64 = 40;
    let content = support::content();
    let setup = Setup { modeled: true, ..CLASSIC };
    let category = categories(setup);
    let factions = {
        let driver = ai_vs_ai(setup, 0);
        let view = driver.campaign.view(Viewer::Commander(Side::A), driver.now());
        PerSide::from_fn(|side| view.factions[side].id.as_str().to_owned())
    };
    let ai_side = |seed: u64| if seed.is_multiple_of(2) { Side::A } else { Side::B };
    let mut csv = String::from("edge,chance,income,turn,games,category,held\n");
    let mut lost_csv = String::from("edge,chance,income,category,lost_per_battle\n");
    for (fixed, chance) in [(true, 0.85), (true, 0.7), (false, 0.85), (false, 0.7)] {
        for factor in [1.0, 2.0, 3.0, 4.0, 5.0] {
            let endings = parallel(games, |seed| {
                let ai = ai_side(seed);
                let gameplay = paid(&factions, ai, factor);
                let commanders = PerSide::from_fn(|_| MASTER);
                let edge = if fixed { Edge::Fixed(ai.opponent(), chance) } else { Edge::Odds(ai.opponent(), chance / (1.0 - chance)) };
                play_with(setup, seed, commanders, &content, &gameplay, Some(edge))
            });
            let kind = if fixed { "always" } else { "even" };
            println!("player wins {chance:<4} {kind:<6} ai income x{factor:<2} {}", economy_summary(&endings, ai_side, &category));
            for (turn, (games, held)) in (1..).zip(holdings_by_turn(&endings, ai_side)) {
                for (cat, mean) in held {
                    writeln!(csv, "{kind},{chance},x{factor},{turn},{games},{cat},{mean:.3}").expect("writing to a String cannot fail");
                }
            }
            for (cat, mean) in lost_per_battle(&endings, ai_side, &category) {
                writeln!(lost_csv, "{kind},{chance},x{factor},{cat},{mean:.3}").expect("writing to a String cannot fail");
            }
        }
    }
    if let Ok(path) = std::env::var("GC_RICH_AI_CSV") {
        std::fs::write(&path, csv).expect("the report CSV is written");
        std::fs::write(path.replace(".csv", "-lost.csv"), lost_csv).expect("the loss CSV is written");
    }
}

/// The AI paid 1x, 2x and 3x what the stand-in player earns, as in [`rich_ai`], with this
/// checkout's shop (a milder cruel AI: no buy cap or ship wait change). With `GC_BOOSTED_AI_CSV` set, it writes the
/// same holdings and loss CSVs as [`rich_ai`].
#[test]
#[ignore = "long self-play report; run with --release -- --ignored --nocapture"]
fn boosted_ai() {
    let games: u64 = 40;
    let content = support::content();
    let setup = Setup { modeled: true, ..CLASSIC };
    let category = categories(setup);
    let factions = {
        let driver = ai_vs_ai(setup, 0);
        let view = driver.campaign.view(Viewer::Commander(Side::A), driver.now());
        PerSide::from_fn(|side| view.factions[side].id.as_str().to_owned())
    };
    let ai_side = |seed: u64| if seed.is_multiple_of(2) { Side::A } else { Side::B };
    // GC_BOOSTED_LEVELS (padawan,knight,master; level@focus overrides the focus) plays each level at its own shop
    // focus; unset, master at focus 1.5.
    let commanders: Vec<(String, Commander)> = std::env::var("GC_BOOSTED_LEVELS").map_or_else(
        |_| vec![("budgets: focus 1.5".to_owned(), Commander::Focused(BotDifficulty::Master, 1.5))],
        |list| {
            list.split(',')
                .map(|entry| {
                    let (level, focus) = entry.split_once('@').map_or((entry, None), |(level, focus)| (level, Some(focus.parse::<f64>().expect("a focus"))));
                    let level: BotDifficulty = serde_json::from_value(serde_json::json!(level)).expect("a difficulty level");
                    (entry.to_owned(), focus.map_or(Commander::Ai(level), |focus| Commander::Focused(level, focus)))
                })
                .collect()
        },
    );
    let mut csv = String::from("edge,chance,income,turn,games,category,held\n");
    let mut lost_csv = String::from("edge,chance,income,category,lost_per_battle\n");
    for (fixed, chance) in [(true, 0.85), (false, 0.85), (false, 0.7)] {
        let factors: Vec<f64> = std::env::var("GC_BOOSTED_FACTORS").map_or_else(|_| vec![1.0, 2.0, 3.0], |list| list.split(',').map(|factor| factor.parse().expect("a number")).collect());
        for ((name, ai_commander), &factor) in commanders.iter().flat_map(|commander| factors.iter().map(move |factor| (commander, factor))) {
            let ai_commander = *ai_commander;
            let label = format!("{name} {factor}x");
            let endings = parallel(games, |seed| {
                let ai = ai_side(seed);
                let gameplay = paid(&factions, ai, factor);
                let commanders = PerSide::from_fn(|side| if side == ai { ai_commander } else { MASTER });
                let edge = if fixed { Edge::Fixed(ai.opponent(), chance) } else { Edge::Odds(ai.opponent(), chance / (1.0 - chance)) };
                play_with(setup, seed, commanders, &content, &gameplay, Some(edge))
            });
            let kind = if fixed { "always" } else { "even" };
            println!("player wins {chance:<4} {kind:<6} {label:<18} {}; {}", economy_summary(&endings, ai_side, &category), windows(&endings, ai_side));
            for (turn, (games, held)) in (1..).zip(holdings_by_turn(&endings, ai_side)) {
                for (cat, median) in held {
                    writeln!(csv, "{kind},{chance},{label},{turn},{games},{cat},{median:.3}").expect("writing to a String cannot fail");
                }
            }
            for (cat, mean) in lost_per_battle(&endings, ai_side, &category) {
                writeln!(lost_csv, "{kind},{chance},{label},{cat},{mean:.3}").expect("writing to a String cannot fail");
            }
        }
    }
    if let Ok(path) = std::env::var("GC_BOOSTED_AI_CSV") {
        std::fs::write(&path, csv).expect("the report CSV is written");
        std::fs::write(path.replace(".csv", "-lost.csv"), lost_csv).expect("the loss CSV is written");
    }
}

/// Troops worth next to nothing past one battle's stock (shipped since 2026-12-13), against the stand-in player as in
/// [`rich_ai`]: the master AI at focus 4, at focus `SOFT_FOCUS`, and at focus `SOFT_FOCUS` as a cruel master (both
/// sides run cruel, and the stand-in player's faction's capture and loss rewards are scaled back by the AI credit
/// percent, so the player earns 1x and only the AI is paid more; the player keeps the cruel buy cap and ship wait). With `GC_COVERAGE_AI_CSV` set, it writes the
/// same holdings and loss CSVs as [`rich_ai`].
#[test]
#[ignore = "long self-play report; run with --release -- --ignored --nocapture"]
fn coverage_ai() {
    const SOFT_FOCUS: f64 = 1.5;
    let games: u64 = 40;
    let content = support::content();
    let plain = Setup { modeled: true, ..CLASSIC };
    let cruel = Setup { cruel: true, difficulty: "master", ..plain };
    let category = categories(plain);
    let factions = {
        let driver = ai_vs_ai(plain, 0);
        let view = driver.campaign.view(Viewer::Commander(Side::A), driver.now());
        PerSide::from_fn(|side| view.factions[side].id.as_str().to_owned())
    };
    #[expect(clippy::cast_precision_loss, reason = "percents of a few hundred")]
    let (plain_share, cruel_share) = (100.0 / AI_CREDIT_PERCENT as f64, 100.0 / CRUEL_AI_CREDIT_PERCENT as f64);
    let ai_side = |seed: u64| if seed.is_multiple_of(2) { Side::A } else { Side::B };
    let mut csv = String::from("edge,chance,income,turn,games,category,held\n");
    let mut lost_csv = String::from("edge,chance,income,category,lost_per_battle\n");
    let soft = Commander::Focused(BotDifficulty::Master, SOFT_FOCUS);
    let variants = [
        ("focus 4".to_owned(), MASTER, plain),
        (format!("focus {SOFT_FOCUS}"), soft, plain),
        (format!("focus {SOFT_FOCUS} cruel"), soft, cruel),
    ];
    for (fixed, chance) in [(true, 0.85), (true, 0.7), (false, 0.85), (false, 0.7)] {
        for (label, ai_commander, setup) in &variants {
            let endings = parallel(games, |seed| {
                let ai = ai_side(seed);
                let share = if setup.cruel { cruel_share } else { plain_share };
                let gameplay = serde_json::json!({ "factionDefaults": { factions[ai.opponent()].clone(): { "winReward": share, "lossReward": 0.2 * share } } });
                let commanders = PerSide::from_fn(|side| if side == ai { *ai_commander } else { MASTER });
                let edge = if fixed { Edge::Fixed(ai.opponent(), chance) } else { Edge::Odds(ai.opponent(), chance / (1.0 - chance)) };
                play_with(*setup, seed, commanders, &content, &gameplay, Some(edge))
            });
            let kind = if fixed { "always" } else { "even" };
            println!("player wins {chance:<4} {kind:<6} {label:<34} {}", economy_summary(&endings, ai_side, &category));
            for (turn, (games, held)) in (1..).zip(holdings_by_turn(&endings, ai_side)) {
                for (cat, median) in held {
                    writeln!(csv, "{kind},{chance},{label},{turn},{games},{cat},{median:.3}").expect("writing to a String cannot fail");
                }
            }
            for (cat, mean) in lost_per_battle(&endings, ai_side, &category) {
                writeln!(lost_csv, "{kind},{chance},{label},{cat},{mean:.3}").expect("writing to a String cannot fail");
            }
        }
    }
    if let Ok(path) = std::env::var("GC_COVERAGE_AI_CSV") {
        std::fs::write(&path, csv).expect("the report CSV is written");
        std::fs::write(path.replace(".csv", "-lost.csv"), lost_csv).expect("the loss CSV is written");
    }
}

/// The master AI drawing its buys with a softer shop focus, against the stand-in player as in [`rich_ai`]: shipped
/// (focus 4), focus `SOFT_FOCUS`, and focus `SOFT_FOCUS` paid 0.4 of the base capture reward a turn (see
/// [`stipend_ai`]). With `GC_FOCUS_AI_CSV` set, it writes the same holdings and loss CSVs as [`rich_ai`].
#[test]
#[ignore = "long self-play report; run with --release -- --ignored --nocapture"]
fn focus_ai() {
    const SOFT_FOCUS: f64 = 1.5;
    let games: u64 = 40;
    let content = support::content();
    let setup = Setup { modeled: true, ..CLASSIC };
    let category = categories(setup);
    let stipend = {
        let driver = ai_vs_ai(setup, 0);
        let gameplay = &driver.campaign.meta().settings.gameplay;
        #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "a small positive credit amount")]
        let amount = (0.4 * gameplay.win_reward * gameplay.scale).round() as u64;
        amount
    };
    let ai_side = |seed: u64| if seed.is_multiple_of(2) { Side::A } else { Side::B };
    let mut csv = String::from("edge,chance,income,turn,games,category,held\n");
    let mut lost_csv = String::from("edge,chance,income,category,lost_per_battle\n");
    let variants = [
        ("focus 4 (shipped)".to_owned(), MASTER, None),
        (format!("focus {SOFT_FOCUS}"), Commander::Focused(BotDifficulty::Master, SOFT_FOCUS), None),
        (format!("focus {SOFT_FOCUS} +{stipend}/turn"), Commander::Focused(BotDifficulty::Master, SOFT_FOCUS), Some(stipend)),
    ];
    for (fixed, chance) in [(true, 0.85), (true, 0.7), (false, 0.85), (false, 0.7)] {
        for (label, ai_commander, paid) in &variants {
            let endings = parallel(games, |seed| {
                let ai = ai_side(seed);
                let commanders = PerSide::from_fn(|side| if side == ai { *ai_commander } else { MASTER });
                let edge = if fixed { Edge::Fixed(ai.opponent(), chance) } else { Edge::Odds(ai.opponent(), chance / (1.0 - chance)) };
                play_paid(setup, seed, commanders, &content, &serde_json::Value::Null, Some(edge), paid.map(|amount| (ai, amount)))
            });
            let kind = if fixed { "always" } else { "even" };
            println!("player wins {chance:<4} {kind:<6} {label:<22} {}", economy_summary(&endings, ai_side, &category));
            for (turn, (games, held)) in (1..).zip(holdings_by_turn(&endings, ai_side)) {
                for (cat, mean) in held {
                    writeln!(csv, "{kind},{chance},{label},{turn},{games},{cat},{mean:.3}").expect("writing to a String cannot fail");
                }
            }
            for (cat, mean) in lost_per_battle(&endings, ai_side, &category) {
                writeln!(lost_csv, "{kind},{chance},{label},{cat},{mean:.3}").expect("writing to a String cannot fail");
            }
        }
    }
    if let Ok(path) = std::env::var("GC_FOCUS_AI_CSV") {
        std::fs::write(&path, csv).expect("the report CSV is written");
        std::fs::write(path.replace(".csv", "-lost.csv"), lost_csv).expect("the loss CSV is written");
    }
}

/// The AI paid a flat share of a capture every turn whatever happens, against the stand-in player as in [`rich_ai`]:
/// shipped, and plus `STIPEND_SHARE` of the base capture reward (`winReward` x `scale`) at the start of each turn.
/// With `GC_STIPEND_AI_CSV` set, it writes the same holdings and loss CSVs as [`rich_ai`].
#[test]
#[ignore = "long self-play report; run with --release -- --ignored --nocapture"]
fn stipend_ai() {
    const STIPEND_SHARE: f64 = 0.4;
    let games: u64 = 40;
    let content = support::content();
    let setup = Setup { modeled: true, ..CLASSIC };
    let category = categories(setup);
    let stipend = {
        let driver = ai_vs_ai(setup, 0);
        let gameplay = &driver.campaign.meta().settings.gameplay;
        #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "a small positive credit amount")]
        let amount = (STIPEND_SHARE * gameplay.win_reward * gameplay.scale).round() as u64;
        amount
    };
    let ai_side = |seed: u64| if seed.is_multiple_of(2) { Side::A } else { Side::B };
    let mut csv = String::from("edge,chance,income,turn,games,category,held\n");
    let mut lost_csv = String::from("edge,chance,income,category,lost_per_battle\n");
    for (fixed, chance) in [(true, 0.85), (true, 0.7), (false, 0.85), (false, 0.7)] {
        for (label, paid) in [("shipped".to_owned(), None), (format!("+{stipend}/turn"), Some(stipend))] {
            let endings = parallel(games, |seed| {
                let ai = ai_side(seed);
                let commanders = PerSide::from_fn(|_| MASTER);
                let edge = if fixed { Edge::Fixed(ai.opponent(), chance) } else { Edge::Odds(ai.opponent(), chance / (1.0 - chance)) };
                play_paid(setup, seed, commanders, &content, &serde_json::Value::Null, Some(edge), paid.map(|amount| (ai, amount)))
            });
            let kind = if fixed { "always" } else { "even" };
            println!("player wins {chance:<4} {kind:<6} {label:<12} {}", economy_summary(&endings, ai_side, &category));
            for (turn, (games, held)) in (1..).zip(holdings_by_turn(&endings, ai_side)) {
                for (cat, mean) in held {
                    writeln!(csv, "{kind},{chance},{label},{turn},{games},{cat},{mean:.3}").expect("writing to a String cannot fail");
                }
            }
            for (cat, mean) in lost_per_battle(&endings, ai_side, &category) {
                writeln!(lost_csv, "{kind},{chance},{label},{cat},{mean:.3}").expect("writing to a String cannot fail");
            }
        }
    }
    if let Ok(path) = std::env::var("GC_STIPEND_AI_CSV") {
        std::fs::write(&path, csv).expect("the report CSV is written");
        std::fs::write(path.replace(".csv", "-lost.csv"), lost_csv).expect("the loss CSV is written");
    }
}

/// The AI side's mean spawns lost per battle by unit category, over all its battles.
fn lost_per_battle(endings: &[arena::Ending], ai_side: impl Fn(u64) -> Side, category: &BTreeMap<String, String>) -> BTreeMap<String, f64> {
    let mut sums: BTreeMap<String, f64> = ["reinforcements", "vehicles", "heroes"].iter().map(|cat| ((*cat).to_owned(), 0.0)).collect();
    let mut battles = 0_u32;
    for (seed, ending) in (0..).zip(endings) {
        for used in &ending.lost[ai_side(seed)] {
            battles += 1;
            for (item, count) in used {
                if let Some(sum) = category.get(item).and_then(|cat| sums.get_mut(cat)) {
                    *sum += f64::from(*count);
                }
            }
        }
    }
    for sum in sums.values_mut() {
        *sum /= f64::from(battles.max(1));
    }
    sums
}

/// What the AI side holds by category after shopping on each turn to the cap: the median over the games still running
/// that turn (a few stalled games pile up stock and would carry a mean), with how many those are.
fn holdings_by_turn(endings: &[arena::Ending], ai_side: impl Fn(u64) -> Side) -> Vec<(u32, BTreeMap<String, f64>)> {
    let mut seen: Vec<(u32, BTreeMap<String, Vec<u32>>)> = vec![(0, BTreeMap::new()); arena::TURN_CAP as usize];
    for (seed, ending) in (0..).zip(endings) {
        let series = &ending.holdings[ai_side(seed)];
        for (turn, held) in series {
            let Some((games, counts)) = seen.get_mut(usize::try_from(*turn).unwrap_or(1).saturating_sub(1)) else { continue };
            *games += 1;
            for (cat, count) in held {
                counts.entry(cat.clone()).or_default().push(*count);
            }
        }
        // Cumulative buys (`bought:<category>`) keep a finished game's final count, so their median never falls.
        if let Some((last, held)) = series.last() {
            for (_, counts) in seen.iter_mut().skip(usize::try_from(*last).unwrap_or(0)) {
                for (cat, count) in held.iter().filter(|(cat, _)| cat.starts_with("bought:")) {
                    counts.entry(cat.clone()).or_default().push(*count);
                }
            }
        }
    }
    seen.into_iter()
        .map(|(games, counts)| {
            let mut medians = BTreeMap::new();
            for (cat, mut values) in counts {
                values.sort_unstable();
                let mid = values.len() / 2;
                let median = if values.len() % 2 == 1 { f64::from(values[mid]) } else { f64::midpoint(f64::from(values[mid - 1]), f64::from(values[mid])) };
                // Troop stock moves in whole packs, so its median hides dips and sparse types: report the mean too.
                if cat.starts_with("unit:") || cat.starts_with("troops-of:") || cat == "reinforcements" {
                    #[expect(clippy::cast_precision_loss, reason = "at most a few hundred games")]
                    let mean = values.iter().map(|value| f64::from(*value)).sum::<f64>() / values.len() as f64;
                    medians.insert(format!("mean:{cat}"), mean);
                }
                if cat == "reinforcements" {
                    #[expect(clippy::cast_precision_loss, reason = "at most a few hundred games")]
                    let short = values.iter().filter(|value| **value < ARENA_PACK).count() as f64 / values.len() as f64;
                    medians.insert("short:reinforcements".to_owned(), short);
                }
                medians.insert(cat, median);
            }
            (games, medians)
        })
        .collect()
}


/// One line on the AI side's economy over `endings` (the AI on `ai_side(seed)`): campaign share and battles won,
/// Reinforcement spawns in one bot pack in the shipped balance: the stock that covers one battle.
const ARENA_PACK: u32 = 10;
/// Window lengths counted one by one; longer windows count in the last bin.
const WINDOW_BINS: u32 = 8;

/// Reward overrides that pay the AI's faction `factor` times what the stand-in player's faction earns: every arena
/// side is an AI side and earns [`AI_CREDIT_PERCENT`], so both rewards are scaled back by it.
fn paid(factions: &PerSide<String>, ai: Side, factor: f64) -> serde_json::Value {
    #[expect(clippy::cast_precision_loss, reason = "a percent of a few hundred")]
    let base = 100.0 / AI_CREDIT_PERCENT as f64;
    serde_json::json!({ "factionDefaults": {
        factions[ai].clone(): { "winReward": factor * base, "lossReward": 0.2 * factor * base },
        factions[ai.opponent()].clone(): { "winReward": base, "lossReward": 0.2 * base }
    } })
}

/// How long the AI stays short of one pack after a battle drains it: each run of turns ending below [`ARENA_PACK`]
/// after shopping that follows a turn at or above it, counted per 100 turns, with the mean run and the share of runs
/// of one, two and three or more turns.
fn windows(endings: &[arena::Ending], ai_side: impl Fn(u64) -> Side) -> String {
    let (mut runs, mut turns): (Vec<u32>, u32) = (Vec::new(), 0);
    for (seed, ending) in (0..).zip(endings) {
        let stock: Vec<u32> = ending.holdings[ai_side(seed)].iter().map(|(_, held)| held.get("reinforcements").copied().unwrap_or(0)).collect();
        turns += u32::try_from(stock.len()).unwrap_or(u32::MAX);
        let (mut covered, mut run) = (false, 0);
        for held in stock {
            if held >= ARENA_PACK {
                if run > 0 {
                    runs.push(run);
                }
                (covered, run) = (true, 0);
            } else if covered {
                run += 1;
            }
        }
        if run > 0 {
            runs.push(run);
        }
    }
    let count = |test: fn(u32) -> bool| runs.iter().filter(|run| test(**run)).count();
    #[expect(clippy::cast_precision_loss, reason = "at most a few thousand runs and turns")]
    let (per_100, mean, share) = (
        100.0 * runs.len() as f64 / f64::from(turns.max(1)),
        f64::from(runs.iter().sum::<u32>()) / runs.len().max(1) as f64,
        |n: usize| 100.0 * n as f64 / runs.len().max(1) as f64,
    );
    format!(
        "windows/100 turns {per_100:.1}, mean {mean:.2} turns (1: {:.0}%, 2: {:.0}%, 3+: {:.0}%); lengths {}",
        share(count(|run| run == 1)),
        share(count(|run| run == 2)),
        share(count(|run| run >= 3)),
        (1..=WINDOW_BINS).map(|length| runs.iter().filter(|run| (**run).min(WINDOW_BINS) == length).count().to_string()).collect::<Vec<_>>().join(",")
    )
}

/// credits per turn, mean treasury at planning, buys per turn by category, and heroes per 100 turns.
fn economy_summary(endings: &[arena::Ending], ai_side: impl Fn(u64) -> Side, category: &BTreeMap<String, String>) -> String {
    let (mut share, mut turns, mut battles, mut won, mut earned, mut held, mut samples) = (0.0, 0_u32, 0_u32, 0_u32, 0_u64, 0_u64, 0_u64);
    let mut buys: BTreeMap<&str, u32> = BTreeMap::new();
    for (seed, ending) in (0..).zip(endings) {
        let ai = ai_side(seed);
        share += match ending.winner {
            Some(winner) if winner == ai => 1.0,
            Some(_) => 0.0,
            None => 0.5,
        };
        turns += ending.turns;
        battles += ending.attacks[Side::A] + ending.attacks[Side::B];
        won += ending.battles_won[ai];
        earned += ending.earned[ai].iter().map(|(_, _, credits)| credits).sum::<u64>();
        held += ending.treasury[ai].iter().sum::<u64>();
        samples += ending.treasury[ai].len() as u64;
        for (_, item) in &ending.buys[ai] {
            *buys.entry(category.get(item).map_or("?", String::as_str)).or_default() += 1;
        }
    }
    let per_turn = f64::from(turns.max(1));
    let total: u32 = buys.values().sum();
    let shares: Vec<String> = buys.iter().map(|(cat, count)| format!("{cat} {:.0}%", 100.0 * f64::from(*count) / f64::from(total.max(1)))).collect();
    #[expect(clippy::cast_precision_loss, reason = "report totals are far below 2^52")]
    let (games, earned, treasury) = (endings.len().max(1) as f64, earned as f64 / per_turn, held as f64 / samples.max(1) as f64);
    let share = share / games;
    format!(
        "ai campaigns {share:.2} ({:.0} turns) battles {:.2}; earned/turn {earned:.0}, treasury {treasury:.0}; buys/turn {:.2} ({}); heroes/100 turns {:.1}",
        per_turn / games,
        f64::from(won) / f64::from(battles.max(1)),
        f64::from(total) / per_turn,
        shares.join(", "),
        100.0 * f64::from(buys.get("heroes").copied().unwrap_or(0)) / per_turn,
    )
}

/// The stand-in player's chance of winning each battle, attacking or defending.
const PLAYER_WIN_CHANCE: f64 = 0.85;

/// Prints side A's shop prices under the faction override `cheap` for its faction `faction` as a share of the shipped
/// ones: the lowest and highest ratio over every row and upgrade rung, and the ship.
fn print_price_ratio(setup: Setup, faction: &str, cheap: &serde_json::Value) {
    let prices = |driver: &support::Driver| {
        let view = driver.campaign.view(Viewer::Commander(Side::A), driver.now());
        let mut out: BTreeMap<String, u64> = view
            .shop
            .expect("a commander sees the shop")
            .items
            .into_iter()
            .flat_map(|item| match item {
                ShopItemView::Unit { id, cost, .. } => vec![(id.as_str().to_owned(), cost.get())],
                ShopItemView::Upgrade { id, tiers, .. } => {
                    tiers.iter().enumerate().skip(1).map(|(rung, tier)| (format!("{}#{rung}", id.as_str()), tier.price.get())).collect()
                }
            })
            .collect();
        out.insert("ship".to_owned(), view.factions[Side::A].ship_cost.get());
        out
    };
    let shipped = prices(&ai_vs_ai(setup, 0));
    let halved = prices(&arena::ai_vs_ai_with(setup, 0, &serde_json::json!({ "factionDefaults": { faction: cheap } })));
    #[expect(clippy::cast_precision_loss, reason = "prices are far below 2^52")]
    let ratios: Vec<f64> = shipped.iter().filter(|(_, price)| **price > 0).map(|(id, price)| halved[id] as f64 / *price as f64).collect();
    let low = ratios.iter().copied().fold(f64::INFINITY, f64::min);
    let high = ratios.iter().copied().fold(0.0, f64::max);
    println!("{faction} prices halved: ratio to shipped {low:.2}-{high:.2} over {} prices (ship {} -> {})", ratios.len(), shipped["ship"], halved["ship"]);
}

/// A faction override that halves every shipped price: category defaults, item costs, upgrade ladders and the ship.
fn halved_prices(shipped: &serde_json::Value) -> serde_json::Value {
    /// Halves every number in `value`, recursively.
    fn halve(value: &serde_json::Value) -> serde_json::Value {
        match value {
            serde_json::Value::Number(number) => serde_json::json!(number.as_f64().unwrap_or(0.0) / 2.0),
            serde_json::Value::Object(map) => map.iter().map(|(key, value)| (key.clone(), halve(value))).collect(),
            serde_json::Value::Array(items) => items.iter().map(halve).collect(),
            other => other.clone(),
        }
    }
    let mut out = serde_json::Map::new();
    for key in ["categoryDefaults", "itemCosts", "tiers", "shipCost"] {
        out.insert(key.to_owned(), halve(&shipped[key]));
    }
    serde_json::Value::Object(out)
}

/// Prints the cheapest price of each unit category in either side's shop on `setup`'s galaxy.
fn print_unit_prices(setup: Setup) {
    let driver = ai_vs_ai(setup, 0);
    let mut cheapest: BTreeMap<String, u64> = BTreeMap::new();
    for side in Side::BOTH {
        let shop = driver.campaign.view(Viewer::Commander(side), driver.now()).shop.expect("a commander sees the shop");
        for item in shop.items {
            if let ShopItemView::Unit { category, cost, .. } = item {
                let price = cheapest.entry(category).or_insert(u64::MAX);
                *price = (*price).min(cost.get());
            }
        }
    }
    println!("cheapest unit per category: {cheapest:?}");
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
