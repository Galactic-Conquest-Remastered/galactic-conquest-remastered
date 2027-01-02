//! Self-play arena: two AI commanders play a whole campaign through the real rules, battles decided by a seeded coin
//! or by the odds model (`gc_ai::odds`) from both sides' shops, which also uses up stock the way bots do.

#![allow(dead_code, reason = "each test file uses a different subset of the arena")]

pub mod legacy;

use gc_content::{Content, PerSide, Side};
use std::collections::BTreeMap;

use gc_domain::{Actor, Command, Cx, Event, HIGH_AI_INCOME_PERCENT, IncomeSource, Phase, PlayerId, Report, ShopItemView, Viewer};
use rand::{Rng, SeedableRng};
use rand_chacha::ChaCha8Rng;

use crate::support::{self, Driver, Options, seat};

/// Turns after which an unfinished campaign counts as a draw.
pub const TURN_CAP: u32 = 200;
/// The AI income the arena plays at unless a setup is rich, in percent.
pub const AI_INCOME_PERCENT: u32 = 200;

/// Who commands a side.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Commander {
    /// The strategic AI.
    Ai,
    /// The strategic AI, shopping by win chance per credit (`gc_ai::ShopMind::WinChance`).
    WinShop,
    /// The strategic AI drawing its buys with another shop focus.
    Focused(f64),
    /// The planner gc-ai shipped before the strategic AI.
    Legacy,
}

/// A campaign setup: galaxy, win rule, how battles are decided and whether the AI income is high.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Setup {
    /// Galaxy id.
    pub galaxy: &'static str,
    /// Win rule (`all-planets` or `capital`).
    pub win: &'static str,
    /// Battles by the odds model from both shops instead of a coin.
    pub modeled: bool,
    /// A high AI income on both sides (both are AI sides here): [`HIGH_AI_INCOME_PERCENT`] of every battle credit in
    /// place of [`AI_INCOME_PERCENT`].
    pub rich: bool,
}
/// Spawns of each stocked unit a modeled battle uses up per side: about what bots used of one stocked unit in live
/// singleplayer battles (10 of 10, 12 of 20).
const USED_PER_ROW: u32 = 10;

/// Results of `hero` against `villain` over a series; a campaign that hits the turn cap goes to the side
/// owning more planets (adjudication), and to neither when they own as many.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Record {
    /// Hero wins, outright or on planets.
    pub wins: u32,
    /// Villain wins, outright or on planets.
    pub losses: u32,
    /// Capped campaigns with equal planets.
    pub draws: u32,
    /// Campaigns won outright by the win rule, by either side.
    pub finished: u32,
}

/// How one campaign ended.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ending {
    /// The winner, outright or on planets at the cap.
    pub winner: Option<Side>,
    /// True when the win rule ended it before the cap.
    pub finished: bool,
    /// Shop rows each side bought, by item id.
    pub bought: PerSide<BTreeMap<String, u32>>,
    /// Each side's buys in order, with the turn each was made on.
    pub buys: PerSide<Vec<(u32, String)>>,
    /// The last turn played.
    pub turns: u32,
    /// Battles each side started as the attacker.
    pub attacks: PerSide<u32>,
    /// Battles each side won, attacking or defending.
    pub battles_won: PerSide<u32>,
    /// Each side's earnings in order: the turn, the income source, and the credits.
    pub earned: PerSide<Vec<(u32, IncomeSource, u64)>>,
    /// Each side's treasury at the start of every turn's planning.
    pub treasury: PerSide<Vec<u64>>,
    /// Each side's reinforcement spawns in stock at the start of every turn's planning, by unit id.
    pub troops: PerSide<Vec<BTreeMap<String, u32>>>,
    /// What each side holds once it has shopped each turn, by category (see [`holdings`]), with the turn.
    pub holdings: PerSide<Vec<(u32, BTreeMap<String, u32>)>>,
    /// The stock each side lost in each of its battles, by unit id (the report's `used`; empty unless modeled).
    pub lost: PerSide<Vec<BTreeMap<String, u32>>>,
}

impl Record {
    /// The hero's share of campaigns, counting a draw as half.
    #[must_use]
    pub fn score(&self) -> f64 {
        let games = f64::from(self.wins + self.losses + self.draws);
        (f64::from(self.wins) + 0.5 * f64::from(self.draws)) / games.max(1.0)
    }
}

/// A singleplayer campaign whose host stepped off its side, so the AI commands both sides.
#[must_use]
pub fn ai_vs_ai(setup: Setup, seed: u64) -> Driver {
    ai_vs_ai_with(setup, seed, &serde_json::Value::Null)
}

/// [`ai_vs_ai`] with the gameplay settings `gameplay` (a patch over the shipped balance; null for none).
#[must_use]
pub fn ai_vs_ai_with(setup: Setup, seed: u64, gameplay: &serde_json::Value) -> Driver {
    let percent = if setup.rich { HIGH_AI_INCOME_PERCENT } else { AI_INCOME_PERCENT };
    let mut settings = serde_json::json!({ "galaxyId": setup.galaxy, "winCondition": setup.win, "aiIncomePercent": percent });
    // The Large test maps keep three fleets a side; with the shipped two the AI's four-game smoke test fails.
    if setup.galaxy.starts_with("full-galaxy-large") {
        settings["gameplay"] = serde_json::json!({ "maxShips": 3 });
    }
    if let Some(patch) = gameplay.as_object() {
        for (key, value) in patch {
            settings["gameplay"][key] = value.clone();
        }
    }
    let options = Options {
        seats: vec![seat(0, Side::A)],
        play: gc_domain::Play::Singleplayer,
        settings,
        seed,
        ..Options::default()
    };
    let mut driver = Driver::started(&options);
    driver.player(0, Command::AssignSide { player: PlayerId::new(0), side: None }).expect("the host steps off its side");
    driver
}

/// `play(seed)` for every seed in `0..games`, spread over the machine's cores; results come back in seed order, the
/// same as a serial run since every game is seeded on its own.
pub fn parallel<T: Send>(games: u64, play: impl Fn(u64) -> T + Sync) -> Vec<T> {
    let workers = std::thread::available_parallelism().map_or(1, std::num::NonZero::get) as u64;
    let next = std::sync::atomic::AtomicU64::new(0);
    let mut results: Vec<(u64, T)> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..workers.min(games))
            .map(|_| {
                scope.spawn(|| {
                    let mut done = Vec::new();
                    loop {
                        let seed = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        if seed >= games {
                            return done;
                        }
                        done.push((seed, play(seed)));
                    }
                })
            })
            .collect();
        handles.into_iter().flat_map(|handle| handle.join().expect("a game thread panicked")).collect()
    });
    results.sort_by_key(|(seed, _)| *seed);
    results.into_iter().map(|(_, result)| result).collect()
}

/// Plays `games` campaigns of `hero` against `villain`, swapping sides every game, in parallel.
#[must_use]
pub fn series(setup: Setup, hero: Commander, villain: Commander, games: u64) -> Record {
    let content = support::content();
    let hero_side = |seed: u64| if seed % 2 == 0 { Side::A } else { Side::B };
    let endings = parallel(games, |seed| {
        let commanders = PerSide::from_fn(|side| if side == hero_side(seed) { hero } else { villain });
        play(setup, seed, commanders, &content)
    });
    let mut record = Record::default();
    for (seed, ending) in (0..games).zip(endings) {
        let hero_side = hero_side(seed);
        record.finished += u32::from(ending.finished);
        match ending.winner {
            Some(side) if side == hero_side => record.wins += 1,
            Some(_) => record.losses += 1,
            None => record.draws += 1,
        }
    }
    record
}

/// Plays one campaign to a win or the turn cap.
pub fn play(setup: Setup, seed: u64, commanders: PerSide<Commander>, content: &Content) -> Ending {
    play_with(setup, seed, commanders, content, &serde_json::Value::Null, None)
}

/// How one side's battle odds are biased, the way a human outplays bots.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Edge {
    /// The side's odds ratio in every battle times this factor; the shops still matter.
    Odds(Side, f64),
    /// The side wins every battle with this chance, attacking or defending, whatever the shops.
    Fixed(Side, f64),
}

/// [`play`] with the gameplay settings `gameplay` (see [`ai_vs_ai_with`]) and `edge` biasing one side's battle odds.
pub fn play_with(
    setup: Setup,
    seed: u64,
    commanders: PerSide<Commander>,
    content: &Content,
    gameplay: &serde_json::Value,
    edge: Option<Edge>,
) -> Ending {
    play_paid(setup, seed, commanders, content, gameplay, edge, None)
}

/// [`play_with`] with `stipend` paying one side a flat amount at the start of every turn (recorded as trade income).
pub fn play_paid(
    setup: Setup,
    seed: u64,
    commanders: PerSide<Commander>,
    content: &Content,
    gameplay: &serde_json::Value,
    edge: Option<Edge>,
    stipend: Option<(Side, u64)>,
) -> Ending {
    let mut driver = ai_vs_ai_with(setup, seed, gameplay);
    let mut rngs = PerSide::from_fn(|side| ChaCha8Rng::seed_from_u64(seed * 2 + u64::from(side == Side::B)));
    let mut coin = ChaCha8Rng::seed_from_u64(seed ^ 0x5eed);
    let mut bought: PerSide<BTreeMap<String, u32>> = PerSide::from_fn(|_| BTreeMap::new());
    let mut buys: PerSide<Vec<(u32, String)>> = PerSide::from_fn(|_| Vec::new());
    let mut attacks: PerSide<u32> = PerSide::from_fn(|_| 0);
    let mut battles_won: PerSide<u32> = PerSide::from_fn(|_| 0);
    let mut earned: PerSide<Vec<(u32, IncomeSource, u64)>> = PerSide::from_fn(|_| Vec::new());
    let mut treasury: PerSide<Vec<u64>> = PerSide::from_fn(|_| Vec::new());
    let mut troops: PerSide<Vec<BTreeMap<String, u32>>> = PerSide::from_fn(|_| Vec::new());
    let mut held: PerSide<Vec<(u32, BTreeMap<String, u32>)>> = PerSide::from_fn(|_| Vec::new());
    let mut lost: PerSide<Vec<BTreeMap<String, u32>>> = PerSide::from_fn(|_| Vec::new());
    let mut planned = 0;
    while driver.campaign.turn().number <= TURN_CAP {
        let turn = driver.campaign.turn().number;
        match &driver.campaign.turn().phase {
            Phase::Planning { .. } => {
                if planned < turn {
                    planned = turn;
                    if let Some((side, amount)) = stipend {
                        pay(&mut driver, side, amount);
                        earned[side].push((turn, IncomeSource::Trade, amount));
                    }
                    for side in Side::BOTH {
                        treasury[side].push(driver.credits(side));
                        troops[side].push(troop_stock(&driver, side));
                    }
                }
                for side in Side::BOTH {
                    if matches!(driver.campaign.turn().phase, Phase::Planning { .. }) && !driver.campaign.orders(side).done() {
                        let (events, commands) = command_turn(&mut driver, side, commanders[side], &mut rngs[side], content);
                        record_earnings(&mut earned, turn, &events);
                        let mut now = holdings(&driver, side);
                        for command in commands {
                            if let Command::BuyItem { item } = command {
                                *bought[side].entry(item.as_str().to_owned()).or_default() += 1;
                                buys[side].push((turn, item.as_str().to_owned()));
                            }
                        }
                        let categories = categories_of(&driver, side);
                        for (item, category) in &categories {
                            now.entry(format!("bought:{category}")).or_default();
                            if category == "reinforcements" {
                                now.entry(format!("bought:unit:{item}")).or_default();
                            }
                        }
                        for (_, item) in &buys[side] {
                            if let Some(category) = categories.get(item) {
                                *now.entry(format!("bought:{category}")).or_default() += 1;
                                if category == "reinforcements" {
                                    *now.entry(format!("bought:unit:{item}")).or_default() += 1;
                                }
                            }
                        }
                        held[side].push((turn, now));
                    }
                }
            }
            Phase::Battle { fight, .. } => {
                let (attacker, defender, mode) = (fight.attacker, fight.defender, fight.mode.clone());
                let (odds, report) = if setup.modeled { modeled(&driver, attacker, defender, &mode) } else { (0.5, Report::default()) };
                let odds = match edge {
                    None => odds,
                    Some(Edge::Odds(side, factor)) => with_edge(odds, if side == attacker { factor } else { 1.0 / factor }),
                    Some(Edge::Fixed(side, chance)) => if side == attacker { chance } else { 1.0 - chance },
                };
                attacks[attacker] += 1;
                let winner = if coin.random::<f64>() < odds { attacker } else { defender };
                battles_won[winner] += 1;
                for side in [attacker, defender] {
                    lost[side].push(report.used[side].clone());
                }
                let events = driver.system(Command::ReportBattle { winner, report }).expect("the server reports the battle");
                record_earnings(&mut earned, turn, &events);
            }
            _ => break,
        }
    }
    let turns = driver.campaign.turn().number.min(TURN_CAP);
    match driver.campaign.winner() {
        Some(winner) => Ending { winner: Some(winner), finished: true, bought, buys, turns, attacks, battles_won, earned, treasury, troops, holdings: held, lost },
        None => Ending { winner: planet_leader(&driver), finished: false, bought, buys, turns, attacks, battles_won, earned, treasury, troops, holdings: held, lost },
    }
}

/// The attacker's win chance `odds` with its odds ratio multiplied by `factor`.
fn with_edge(odds: f64, factor: f64) -> f64 {
    if odds <= 0.0 || odds >= 1.0 {
        return odds;
    }
    let ratio = odds / (1.0 - odds) * factor;
    ratio / (1.0 + ratio)
}

/// Adds `amount` to `side`'s treasury through a save round trip, since no command grants credits.
fn pay(driver: &mut Driver, side: Side, amount: u64) {
    let mut save = serde_json::to_value(&driver.campaign).expect("a campaign saves");
    let credits = &mut save["economy"][if side == Side::A { "a" } else { "b" }]["credits"];
    *credits = serde_json::json!(credits.as_u64().expect("the treasury is a number") + amount);
    driver.campaign = serde_json::from_value(save).expect("the save loads");
}

/// What `side` holds, by category (spawns in stock for unit categories, rungs owned for upgrades), plus each
/// reinforcement's stock (`unit:<id>`) and their total (`troops-of:<faction>`).
fn holdings(driver: &Driver, side: Side) -> BTreeMap<String, u32> {
    let view = driver.campaign.view(Viewer::Commander(side), driver.now());
    let faction = view.factions[side].id.as_str().to_owned();
    let shop = view.shop.expect("a commander sees the shop");
    let mut out = BTreeMap::new();
    for item in shop.items {
        let (category, count) = match item {
            ShopItemView::Unit { id, category, owned, unlock_mode: false, .. } if category == "reinforcements" => {
                out.insert(format!("unit:{id}"), owned);
                *out.entry(format!("troops-of:{faction}")).or_default() += owned;
                (category, owned)
            }
            ShopItemView::Unit { category, owned, .. } => (category, owned),
            ShopItemView::Upgrade { category, owned_index, .. } => (category, owned_index),
        };
        *out.entry(category).or_default() += count;
    }
    out
}

/// Each of `side`'s shop rows' category, by item id.
fn categories_of(driver: &Driver, side: Side) -> BTreeMap<String, String> {
    let shop = driver.campaign.view(Viewer::Commander(side), driver.now()).shop.expect("a commander sees the shop");
    shop.items
        .into_iter()
        .map(|item| match item {
            ShopItemView::Unit { id, category, .. } | ShopItemView::Upgrade { id, category, .. } => (id.as_str().to_owned(), category),
        })
        .collect()
}

/// `side`'s reinforcement spawns in stock, by unit id.
fn troop_stock(driver: &Driver, side: Side) -> BTreeMap<String, u32> {
    let shop = driver.campaign.view(Viewer::Commander(side), driver.now()).shop.expect("a commander sees the shop");
    shop.items
        .into_iter()
        .filter_map(|item| match item {
            ShopItemView::Unit { id, category, owned, .. } if category == "reinforcements" => Some((id.as_str().to_owned(), owned)),
            _ => None,
        })
        .collect()
}

/// Adds every `CreditsEarned` in `events` to `earned`, on `turn`.
fn record_earnings(earned: &mut PerSide<Vec<(u32, IncomeSource, u64)>>, turn: u32, events: &[Event]) {
    for event in events {
        if let Event::CreditsEarned { side, amount, source, .. } = event {
            earned[*side].push((turn, *source, amount.get()));
        }
    }
}

/// The attacker's odds from both commanders' shops, counting only what the battle's Kyber `mode` lets each side use,
/// and a report that uses up to [`USED_PER_ROW`] of each side's stocked units of those categories.
fn modeled(driver: &Driver, attacker: Side, defender: Side, mode: &str) -> (f64, Report) {
    let shop = |side: Side| driver.campaign.view(Viewer::Commander(side), driver.now()).shop.expect("a commander sees the shop");
    let shops = PerSide::from_fn(shop);
    let odds = gc_ai::odds::win_chance_in(&shops[attacker], &shops[defender], mode);
    let used = PerSide::from_fn(|side| {
        shops[side]
            .items
            .iter()
            .filter_map(|item| match item {
                ShopItemView::Unit { id, category, owned, unlock_mode: false, .. } if *owned > 0 && gc_ai::usable::usable(mode, category) => {
                    Some((id.as_str().to_owned(), (*owned).min(USED_PER_ROW)))
                }
                _ => None,
            })
            .collect::<BTreeMap<_, _>>()
    });
    (odds, Report { used, ..Report::default() })
}

/// The side owning more planets, if they differ.
fn planet_leader(driver: &Driver) -> Option<Side> {
    let owned = |side: Side| driver.campaign.board().owners().filter(|(_, owner)| *owner == Some(side)).count();
    match owned(Side::A).cmp(&owned(Side::B)) {
        std::cmp::Ordering::Greater => Some(Side::A),
        std::cmp::Ordering::Less => Some(Side::B),
        std::cmp::Ordering::Equal => None,
    }
}

/// Plans and sends one side's turn; every planned command must apply. Returns the events and the commands sent.
pub fn command_turn(driver: &mut Driver, side: Side, commander: Commander, rng: &mut ChaCha8Rng, content: &Content) -> (Vec<Event>, Vec<Command>) {
    let commands = {
        let mut cx = Cx { now: driver.now(), rng, content };
        match commander {
            Commander::Ai => gc_ai::Opponent::default().plan(&driver.campaign, side, &mut cx),
            Commander::WinShop => gc_ai::Opponent::default().with_shop(gc_ai::ShopMind::WinChance).plan(&driver.campaign, side, &mut cx),
            Commander::Focused(focus) => gc_ai::Opponent::default().with_focus(focus).plan(&driver.campaign, side, &mut cx),
            Commander::Legacy => legacy::plan_turn(&driver.campaign, side, &mut cx),
        }
    };
    let mut events = Vec::new();
    for command in &commands {
        let shown = format!("{command:?}");
        events.extend(driver.send(Actor::Ai(side), command.clone()).unwrap_or_else(|reject| panic!("planned {shown} was rejected: {reject}")));
    }
    (events, commands)
}
