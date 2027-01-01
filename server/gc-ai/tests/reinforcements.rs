//! The AI side buys reinforcements in a singleplayer campaign, more of them than anything else and of several types,
//! buys no ship in the opening turns, and its battles hand that stock to its bots; on the usual AI income.

#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

use std::collections::{BTreeMap, BTreeSet};

use gc_battle::{Host, Keys, Link, ShopLimits, plan};
use gc_content::Side;
use gc_domain::{Actor, CatalogItem, Command, Cx, Event, PhaseName, Report};
use rand::SeedableRng;
use rand_chacha::ChaCha8Rng;
use support::{Driver, Options, seat};

/// Planning turns and battles played per campaign.
const STEPS: u64 = 30;
/// Reinforcements category id.
const REINFORCEMENTS: &str = "reinforcements";
/// First turn the AI may buy a ship (`FIRST_SHIP_TURN` in the planner).
const FIRST_SHIP_TURN: u32 = 5;
/// Reinforcement spawns of one row the AI's bots use in a reported battle (the arena's modeled use).
const USED_PER_ROW: u32 = 10;

/// Zeroes the shipped starting loadout so AI reinforcement-buying tests start from an empty stock.
fn empty_loadout() -> serde_json::Value {
    let counts: serde_json::Map<String, serde_json::Value> = gc_content::Balance::shipped()
        .loadout_of(Side::A)
        .counts
        .keys()
        .map(|k| (k.clone(), serde_json::json!(0)))
        .collect();
    let side = serde_json::json!({ "counts": counts, "gunTier": 0, "starUnlocks": 0 });
    serde_json::json!({ "a": side, "b": side })
}

/// A singleplayer campaign on the shipped classic galaxy from an empty stock: one human on side `a`, who buys nothing,
/// and the AI on side `b` on 200% income.
fn singleplayer(seed: u64) -> Driver {
    let gameplay = serde_json::json!({ "loadout": empty_loadout() });
    let settings = serde_json::json!({ "galaxyId": "classic-galaxy", "aiIncomePercent": 200, "gameplay": gameplay });
    let options = Options { seats: vec![seat(0, Side::A)], play: gc_domain::Play::Singleplayer, settings, seed, ..Options::default() };
    Driver::started(&options)
}

/// What the AI bought over a campaign.
#[derive(Debug, Default)]
struct Bought {
    /// Shop rows bought per category (upgrade rungs count as `upgrades`).
    by_category: BTreeMap<String, u32>,
    /// Distinct reinforcement rows bought.
    reinforcement_types: BTreeSet<String>,
    /// Turns on which the AI bought a ship.
    ship_turns: Vec<u32>,
}

impl Bought {
    /// Rows bought in `category`.
    fn count(&self, category: &str) -> u32 {
        self.by_category.get(category).copied().unwrap_or(0)
    }
}

/// Plans and applies the AI's turn on side `b`, adding its shop buys to `bought`.
fn ai_turn(driver: &mut Driver, seed: u64, bought: &mut Bought) {
    let content = support::content();
    let mut rng = ChaCha8Rng::seed_from_u64(seed);
    let mut cx = Cx { now: driver.now(), rng: &mut rng, content: &content };
    let commands = gc_ai::plan_turn(&driver.campaign, Side::B, &mut cx);
    for command in commands {
        if matches!(command, Command::BuyShip { .. }) {
            bought.ship_turns.push(driver.campaign.turn().number);
        }
        for event in driver.send(Actor::Ai(Side::B), command).unwrap() {
            if let Event::ItemBought { purchase, .. } = event {
                let category = category_of(driver, purchase.item.as_str());
                if category == REINFORCEMENTS {
                    bought.reinforcement_types.insert(purchase.item.to_string());
                }
                *bought.by_category.entry(category).or_default() += 1;
            }
        }
    }
}

/// The category of a row in the AI side's catalog; upgrades are `upgrades`.
fn category_of(driver: &Driver, item: &str) -> String {
    match driver.campaign.market(Side::B).catalog.find(item) {
        Some(CatalogItem::Unit(unit)) => unit.category.id().to_owned(),
        _ => "upgrades".to_owned(),
    }
}

/// The shop limits the plugin gets for the battle being fought.
fn battle_limits(driver: &Driver) -> ShopLimits {
    let host = Host { ingest_port: 1, link: Link::Dial(2), max_players: None };
    let keys = Keys { match_key: "k".to_owned(), secret: "s".to_owned() };
    plan(&driver.campaign, &support::content(), host, keys).unwrap().plugin.shop.expect("the shop is on")
}

/// Checks that the battle hands the AI side's bots every reinforcement it holds: the side's spawn budget (the
/// ledger the plugin charges bots on a side with no humans) carries the stock, and the row has kits to spawn.
fn assert_bots_get_the_stock(driver: &Driver, limits: &ShopLimits, context: &str) {
    for (item, stock) in driver.campaign.economy(Side::B).pool() {
        if *stock == 0 || category_of(driver, item.as_str()) != REINFORCEMENTS {
            continue;
        }
        assert_eq!(limits.budget[Side::B].get(item.as_str()), Some(stock), "{context}: the AI side's budget for {item}");
        let row = limits.units.iter().find(|row| row.item_id == item.as_str() && row.side == Some(Side::B));
        assert!(row.is_some_and(|row| !row.asset_names.is_empty()), "{context}: {item} has kits for the AI side's bots");
    }
}

/// Reports the battle won by `winner` in which the AI side's bots use up to `USED_PER_ROW` of each reinforcement row
/// it stocks, as bots spend their stock in a live battle.
fn report_used(driver: &mut Driver, winner: Side) {
    let mut report = Report::default();
    for (item, stock) in driver.campaign.economy(Side::B).pool() {
        if *stock > 0 && category_of(driver, item.as_str()) == REINFORCEMENTS {
            report.used[Side::B].insert(item.as_str().to_owned(), (*stock).min(USED_PER_ROW));
        }
    }
    driver.system(Command::ReportBattle { winner, report }).unwrap();
}

/// Plays a campaign: the AI plans, the human confirms, and battles alternate winners. Returns what the
/// AI bought and how many battles were fought with AI reinforcement stock on hand.
fn play(seed: u64) -> (Bought, usize) {
    let mut driver = singleplayer(seed);
    let mut bought = Bought::default();
    let mut stocked_battles = 0;
    for step in 0..STEPS {
        match driver.phase() {
            PhaseName::Planning => {
                ai_turn(&mut driver, seed + step, &mut bought);
                if driver.phase() == PhaseName::Planning {
                    driver.confirm(Side::A).unwrap();
                }
            }
            PhaseName::Battle => {
                let context = format!("seed {seed} step {step}");
                assert_bots_get_the_stock(&driver, &battle_limits(&driver), &context);
                let pool = driver.campaign.economy(Side::B).pool();
                if pool.iter().any(|(item, stock)| *stock > 0 && category_of(&driver, item.as_str()) == REINFORCEMENTS) {
                    stocked_battles += 1;
                }
                report_used(&mut driver, if step % 2 == 0 { Side::A } else { Side::B });
            }
            _ => break,
        }
    }
    (bought, stocked_battles)
}

/// Plays six campaigns and checks what the AI bought. Each campaign buys reinforcements,
/// fights with them in stock and buys no ship before `FIRST_SHIP_TURN`; together they buy more reinforcements than
/// any other category, and at least `min_varied` campaigns buy two or more reinforcement types. A single campaign
/// buys only a handful of rows, so the mix is checked over all six.
fn assert_reinforcement_heavy(min_varied: usize) {
    let mut total = Bought::default();
    let mut varied = 0;
    for seed in 1..=6 {
        let (bought, stocked_battles) = play(seed);
        let context = format!("seed {seed}: {bought:?}");
        assert!(bought.count(REINFORCEMENTS) > 0, "{context}: the AI bought reinforcements");
        assert!(stocked_battles > 0, "{context}: a battle had AI reinforcement stock");
        assert!(bought.ship_turns.iter().all(|turn| *turn >= FIRST_SHIP_TURN), "{context}: no ship before turn {FIRST_SHIP_TURN}");
        varied += usize::from(bought.reinforcement_types.len() >= 2);
        for (category, count) in bought.by_category {
            *total.by_category.entry(category).or_default() += count;
        }
    }
    for (category, count) in &total.by_category {
        assert!(category == REINFORCEMENTS || total.count(REINFORCEMENTS) > *count, "reinforcements over {category} in {total:?}");
    }
    assert!(varied >= min_varied, "{varied} of 6 campaigns bought two or more reinforcement types");
}

#[test]
fn the_ai_buys_mostly_reinforcements_of_several_types_and_its_bots_get_them() {
    // The classic Empire sells two reinforcements until it holds Scarif, and the dearer one
    // (Death Trooper, 1000) is often out of a turn's budget, so half the campaigns mixing types is the bar.
    assert_reinforcement_heavy(3);
}

#[test]
fn a_reinforcement_the_ai_side_owns_reaches_its_bots_budget() {
    // The AI side buys a Rocket Trooper pack as soon as it can afford one, then plans the rest of its turn.
    let mut driver = singleplayer(1);
    let item = gc_content::Slug::parse("empire-rocket-trooper").unwrap();
    for step in 0..STEPS {
        match driver.phase() {
            PhaseName::Planning => {
                let _ = driver.send(Actor::Ai(Side::B), Command::BuyItem { item: item.clone() });
                ai_turn(&mut driver, step, &mut Bought::default());
                if driver.phase() == PhaseName::Planning {
                    driver.confirm(Side::A).unwrap();
                }
            }
            PhaseName::Battle => {
                let stock = driver.campaign.economy(Side::B).pool().get(&item).copied().unwrap_or(0);
                if stock > 0 {
                    assert_bots_get_the_stock(&driver, &battle_limits(&driver), &format!("step {step}"));
                    return;
                }
                driver.report(if step % 2 == 0 { Side::A } else { Side::B }).unwrap();
            }
            _ => break,
        }
    }
    panic!("arrange: the AI side never afforded {item} before a battle");
}

