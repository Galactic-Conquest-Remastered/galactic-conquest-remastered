//! Spending: where to build a ship, and which shop rows to buy.
//!
//! A row's value is its strength per credit: the category's weight (content prices already scale strength within a
//! category) times how much the side still needs it. Need follows a response curve of the stock a row holds or the
//! rungs an upgrade has reached, and falls with the buys already made from its category this turn. Reinforcements,
//! vehicles and count-mode heroes are each worth almost nothing once the category's stock covers a battle (see
//! [`cover_need`]; troops are covered by one pack, the others by [`BATTLE_COVER`]), so the money past one battle's worth goes to the other categories or stays
//! in their budgets (see `budget`). Reinforcements
//! gain value as the side loses (pressure) and as the opponent's stock grows, the dearer, stronger rows most. Each
//! buy is drawn at random, a category and then a row of it, in proportion to value raised to the level's focus, so
//! every level mixes reinforcement types, upgrades and the odd hero, and a sharper level picks the best rows more
//! often.

use std::collections::BTreeMap;

use gc_content::{Side, Slug};
use gc_domain::{ShopItemView, ShopView, TurnRecord};
use rand::SeedableRng;
use rand_chacha::ChaCha8Rng;

use crate::allowance::Allowance;
use crate::curve::Curve;
use crate::goal::{self, Goals};
use crate::jitter::Jitter;
use crate::map::Map;
use crate::state::State;
use crate::budget::{Budgets, TroopStock};
use crate::saving::Basket;
use crate::usable::Usability;

/// Reinforcements category id.
const REINFORCEMENTS: &str = "reinforcements";
/// Heroes category id.
const HEROES: &str = "heroes";
/// Strength per credit by shop category id. Reinforcements are the strongest buy and give the enemy its variety;
/// heroes sit idle in modes without heroes (Blast, Strike, Extraction) and bots must earn their battle points first.
const CATEGORY_WEIGHTS: [(&str, f64); 4] = [(REINFORCEMENTS, 1.0), ("upgrades", 0.45), ("vehicles", 0.35), ("heroes", 0.25)];
/// Weight of a category the table does not name.
const OTHER_WEIGHT: f64 = 0.5;
/// Extra value of unlock-mode units, which are never used up.
const LASTING_BONUS: f64 = 1.5;
/// Need for a count-mode row by the spawns it holds: full up to about what bots use of one type in a battle (they
/// take 4 to 13 reinforcement kits a battle, at most 3 alive per kit), then falling, so a 10-spawn pack takes a
/// third off the next copy and stock spreads across types while a stocked reinforcement still outranks a fresh rung.
const STOCK_NEED: Curve = Curve::FlatThenDrop { knee: 5.0, slope: 0.1 };
/// Spawns of the other count-mode categories that cover one battle (user, 2026-12-13): vehicles 2 and heroes 1, about
/// what a side loses of them in a modeled battle. Troops are covered by one pack, the allowance's reserve.
const BATTLE_COVER: [(&str, u32); 2] = [("vehicles", 2), (HEROES, 1)];
/// Share of its value a troop row keeps once the stock covers a battle, halving with each further pack held until the
/// reserve is full (user, 2026-12-13: a side may build a reserve, each extra pack worth less).
const STOCKPILE_NEED: f64 = 0.5;
/// Share of its value a category in [`BATTLE_COVER`] keeps once its whole stock covers a battle; it falls further
/// with the square of the surplus (user, 2026-12-13: a side with one battle's worth should all but stop buying more).
const COVERED_NEED: f64 = 0.02;
/// Least value a row needs to be drawn once the reserve is bought: the rest of the budget stays in the treasury
/// rather than buy rows worth next to nothing (covered troops).
const MIN_DRAW_VALUE: f64 = 0.05;
/// Need for an upgrade by the rungs it has reached.
const RUNG_NEED: Curve = Curve::Decay { slope: 0.35 };
/// Extra reinforcement weight against a fully stocked opponent (`Taste::enemy` at 1).
const ENEMY_WEIGHT: f64 = 0.5;
/// Exponent on a reinforcement's price over the cheapest one's, at full opponent strength: the dearer, stronger
/// troopers (Death Troopers over Rocket Troopers) gain value as the opponent stocks up.
const STRENGTH_TILT: f64 = 1.0;
/// How much the AI favours a reinforcement row over its usual value, by unit id (user, 2026-12-13): Death Troopers,
/// ISB Agents, Sith Troopers and the Resistance Infiltrator (`resistance-spy`) win battles; Ewok Hunters and flame
/// troopers rarely help. The Republic, CIS, First Order and Resistance lean on everything but their jump troopers
/// (the CIS one is the B2-RP Rocket Droid, the First Order one the Jet Trooper), which stay at 1. Raised to the
/// level's focus with the rest of the value, so sharper levels follow it more closely. A unit the table does not
/// name keeps 1.
const UNIT_PREFERENCES: [(&str, f64); 28] = [
    ("empire-death-trooper", 2.0),
    ("empire-isb-agent", 1.6),
    ("rebel-wookiee-warrior", 0.7),
    ("rebel-ewok-hunter", 0.25),
    ("republic-clone-commando", 1.5),
    ("republic-arc-trooper", 1.5),
    ("republic-wookiee-warrior", 1.5),
    ("republic-clone-sharpshooter", 1.5),
    ("republic-clone-engineer", 1.5),
    ("republic-clone-gunner", 1.5),
    ("republic-clone-flametrooper", 0.6),
    ("republic-gungan-warrior", 1.5),
    ("cis-super-battle-droid", 1.5),
    ("cis-commando-droid", 1.5),
    ("cis-droideka", 1.5),
    ("cis-aqua-droid", 1.5),
    ("cis-tactical-droid", 1.5),
    ("cis-combat-magnaguard", 1.5),
    ("cis-magnaguard-protector", 1.5),
    ("first-order-flametrooper", 0.6),
    ("first-order-sith-trooper", 2.0),
    ("first-order-stormtrooper-commander", 1.5),
    ("first-order-guavian", 1.5),
    ("first-order-riot-control-trooper", 1.5),
    ("resistance-spy", 1.8),
    ("resistance-gunner", 1.5),
    ("resistance-combat-medic", 1.5),
    ("resistance-smuggler", 1.5),
];

/// Value the rest of a category keeps after each buy from it this turn, so one turn mixes categories.
const CATEGORY_REPEAT: f64 = 0.75;
/// Most shop rows bought in one turn at the usual income, so a turn's purchase news stays short.
pub(crate) const MAX_PURCHASES: usize = 6;

/// One shop row the side buys.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Offer {
    item: Slug,
    price: u64,
}

impl Offer {
    /// An offer of `item` at `price`.
    pub(crate) fn new(item: Slug, price: u64) -> Self {
        Offer { item, price }
    }

    /// The row's item id.
    pub(crate) fn item(&self) -> &Slug {
        &self.item
    }

    /// Its live price.
    pub(crate) fn price(&self) -> u64 {
        self.price
    }
}

/// How a planner weighs the shop.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Taste {
    /// Exponent on each row's value before the draw: 1 draws in proportion to value, higher favors the best rows.
    pub(crate) focus: f64,
    /// Rubber-band pressure from 0 to 1 (see `pressure`): losing raises the reinforcements' weight up to twofold.
    pub(crate) pressure: f64,
    /// Opponent strength from 0 to 1 (see `intel`): a stocked opponent raises the reinforcements' weight and tilts
    /// them toward the dearer rows.
    pub(crate) enemy: f64,
    /// Most rows bought this turn.
    pub(crate) max_buys: usize,
}

/// Where a turn's shopping may spend from.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Purse<'a> {
    /// The whole budget, with no category held back (a level that never saves).
    Free,
    /// Each category's own budget (see `budget`), from the credits spent on each row so far and the side's turn ledger.
    Budgeted {
        /// Credits spent on each row over the campaign.
        spent: &'a BTreeMap<Slug, u64>,
        /// The side's recent planning phases.
        ledger: &'a [TurnRecord],
    },
}

/// What lowers a row's value as the side owns more of it.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Need {
    /// A count-mode unit: spawns in stock and spawns one buy adds.
    Stock { owned: u32, pack: u32 },
    /// An upgrade at this rung; one rung per turn, since the next price is not the one after.
    Rung(u32),
    /// An unlock-mode unit, bought once for good.
    Lasting,
}

/// A buyable row while the turn's shopping is drawn.
#[derive(Debug, Clone, PartialEq)]
struct Row {
    offer: Offer,
    category: String,
    need: Need,
}

impl Row {
    /// The row's value per credit after `category_buys` buys from its category this turn, scaled by how likely the
    /// coming battles are to let the side use its category (`usable`); `cheapest` is the price of the cheapest
    /// reinforcement row.
    fn value(&self, taste: Taste, usable: f64, category_buys: u32, cheapest: u64) -> f64 {
        let need = match self.need {
            Need::Stock { owned, .. } => STOCK_NEED.at(f64::from(owned)),
            Need::Rung(rung) => RUNG_NEED.at(f64::from(rung)),
            Need::Lasting => LASTING_BONUS,
        };
        let reinforcement = if self.category == REINFORCEMENTS {
            let dearer = credits(self.offer.price) / credits(cheapest).max(1.0);
            (1.0 + taste.pressure) * (1.0 + ENEMY_WEIGHT * taste.enemy) * dearer.powf(STRENGTH_TILT * taste.enemy) * preference(&self.offer.item)
        } else {
            1.0
        };
        weight(&self.category) * usable * reinforcement * need * CATEGORY_REPEAT.powi(i32::try_from(category_buys).unwrap_or(i32::MAX))
    }

    /// Records one buy; returns false when the row cannot be bought again this turn.
    fn bought(&mut self) -> bool {
        match &mut self.need {
            Need::Stock { owned, pack } => {
                *owned = owned.saturating_add(*pack);
                true
            }
            Need::Rung(_) | Need::Lasting => false,
        }
    }
}

/// A turn's shopping within `budget`, in two steps: reinforcement packs until the stock covers a battle, then the
/// rest, every row worth at least [`MIN_DRAW_VALUE`]. A budgeted `purse` buys each row only from its category's
/// budget and keeps the other categories' leftover from ships. Each buy is drawn at random: first a
/// category by the value of its best affordable row, then a row of it by value, so a category with many rows (heroes)
/// gets no more draws than one with few. A count-mode row may be drawn again. Each row's value is scaled by
/// `usability`'s share of its category; upgrades are offered only while `allowance` allows them.
pub(crate) fn shopping(
    shop: &ShopView,
    usability: &Usability,
    allowance: Allowance,
    budget: u64,
    taste: Taste,
    purse: Purse<'_>,
    jitter: &mut Jitter<'_>,
) -> Basket {
    let rows: Vec<Row> = shop.items.iter().filter_map(row).collect();
    let cheapest = rows.iter().filter(|row| row.category == REINFORCEMENTS).map(|row| row.offer.price).min().unwrap_or(1);
    let mut cart = Cart { rows, usability, allowance, budgets: None, taste, cheapest, category_buys: BTreeMap::new(), left: budget, basket: Basket::default() };
    if let Purse::Budgeted { spent, ledger } = purse {
        let live = cart.wanting();
        let mut dearest: BTreeMap<&str, u64> = BTreeMap::new();
        for row in &cart.rows {
            let price = dearest.entry(row.category.as_str()).or_default();
            *price = (*price).max(row.offer.price);
        }
        let troops = TroopStock { now: allowance.stock(), floor: allowance.reserve(), cap: allowance.stockpile() };
        cart.budgets = Some(Budgets::new(shop, spent, budget, ledger, troops, &live, &dearest));
    }
    let mut saving_for_troops = false;
    if let Some(shortage) = cart.budgets.as_ref().and_then(Budgets::shortage) {
        // Choose the trooper first, the same one for the whole shortage, and save toward it if it is out of reach.
        let mut rng = ChaCha8Rng::seed_from_u64(shortage.seed);
        let mut choice = Jitter::new(0.0, &mut rng);
        while cart.allowance.short() && cart.room() {
            let Some(picked) = cart.pick(&mut choice, |row| row.category == REINFORCEMENTS) else { break };
            if !cart.affordable(&cart.rows[picked]) {
                saving_for_troops = true;
                break;
            }
            cart.buy(picked);
        }
    }
    while cart.allowance.short() && cart.room() && !saving_for_troops {
        let Some(drawn) = cart.draw(jitter, |row| row.category == REINFORCEMENTS) else { break };
        cart.buy(drawn);
    }
    while cart.room() {
        let troops_wait = saving_for_troops && cart.allowance.short();
        let Some(drawn) = cart.draw(jitter, |row| cart.value(row) >= MIN_DRAW_VALUE && !(troops_wait && row.category == REINFORCEMENTS)) else { break };
        cart.buy(drawn);
    }
    cart.basket.kept = cart.budgets.as_ref().map_or(0, Budgets::kept).min(cart.left);
    cart.basket
}

/// The need for any more of a category when the side holds `stock` spawns of it and `cover` cover a battle: full
/// while short of a battle, then [`COVERED_NEED`] falling with the square of the surplus.
fn cover_need(stock: u32, cover: u32) -> f64 {
    if stock < cover {
        1.0
    } else {
        COVERED_NEED * (f64::from(cover) / f64::from(stock)).powi(2)
    }
}

/// The need for more troops when the side holds `stock` spawns, `floor` cover a battle and `cap` fill its reserve:
/// full while short of a battle, then [`STOCKPILE_NEED`] halving with each pack held past the floor, then
/// [`cover_need`] past the cap.
fn troop_need(stock: u32, floor: u32, cap: u32) -> f64 {
    if stock < floor {
        1.0
    } else if stock < cap {
        STOCKPILE_NEED * 0.5_f64.powf(f64::from(stock - floor) / f64::from(floor.max(1)))
    } else {
        cover_need(stock, cap)
    }
}

/// One turn's shopping in progress.
struct Cart<'a> {
    rows: Vec<Row>,
    usability: &'a Usability,
    allowance: Allowance,
    /// Each category's budget, when the purse is budgeted.
    budgets: Option<Budgets>,
    taste: Taste,
    /// Price of the cheapest reinforcement row.
    cheapest: u64,
    category_buys: BTreeMap<String, u32>,
    /// Credits still to spend.
    left: u64,
    basket: Basket,
}

impl Cart<'_> {
    /// True while the turn may buy another row.
    fn room(&self) -> bool {
        self.basket.picks.len() < self.taste.max_buys
    }

    /// True when the side may buy `row` at all: the upgrade allowance and its category's budget.
    fn open(&self, row: &Row) -> bool {
        self.allowance.allows(&row.category, row.offer.price) && self.budgets.as_ref().is_none_or(|budgets| budgets.allows(&row.category, row.offer.price, self.allowance.short()))
    }

    /// `row`'s value per credit now; a count-mode row of a category with a cover ([`Cart::cover_of`]) scaled by how
    /// far the category's stock already covers a battle (troops counted as the allowance counts its reserve).
    fn value(&self, row: &Row) -> f64 {
        let cover = match (self.cover_of(&row.category), row.need) {
            (Some(_), Need::Stock { .. }) if row.category == REINFORCEMENTS => {
                troop_need(self.allowance.stock(), self.allowance.reserve(), self.allowance.stockpile())
            }
            (Some(cover), Need::Stock { .. }) => cover_need(self.stock_of(&row.category), cover),
            _ => 1.0,
        };
        cover * row.value(self.taste, self.usability.of(&row.category), self.category_buys.get(&row.category).copied().unwrap_or(0), self.cheapest)
    }

    /// The categories that still want money: those with a buyable row, less any category whose stock already covers
    /// a battle ([`Cart::cover_of`]), so a covered category's budget share goes to the rest rather than pile up.
    fn wanting(&self) -> Vec<&'static str> {
        let mut wanting: Vec<&'static str> = CATEGORY_WEIGHTS
            .iter()
            .map(|(category, _)| *category)
            .filter(|category| self.rows.iter().any(|row| row.category == *category))
            .filter(|category| self.cover_of(category).is_none_or(|cover| self.stock_of(category) < cover))
            .collect();
        wanting.dedup();
        wanting
    }

    /// Spawns of `category` past which it wants no more money, if it has a cover: a full reserve of troops, else its
    /// [`BATTLE_COVER`].
    fn cover_of(&self, category: &str) -> Option<u32> {
        if category == REINFORCEMENTS {
            return Some(self.allowance.stockpile());
        }
        BATTLE_COVER.iter().find(|(covered, _)| *covered == category).map(|(_, cover)| *cover)
    }

    /// Spawns in stock of the count-mode rows of `category`, this turn's buys included.
    fn stock_of(&self, category: &str) -> u32 {
        if category == REINFORCEMENTS {
            return self.allowance.stock();
        }
        self.rows
            .iter()
            .filter(|row| row.category == category)
            .map(|row| if let Need::Stock { owned, .. } = row.need { owned } else { 0 })
            .sum()
    }

    /// True when `row` fits what is left of the budget and the side may buy it.
    fn affordable(&self, row: &Row) -> bool {
        row.offer.price <= self.left && self.open(row)
    }

    /// A random affordable, open row that `keep` accepts: a category by its best row's value, then a row of it.
    fn draw(&self, jitter: &mut Jitter<'_>, keep: impl Fn(&Row) -> bool) -> Option<usize> {
        self.choose(jitter, |row| self.affordable(row) && keep(row))
    }

    /// A random row that `keep` accepts, affordable or not, as [`Cart::draw`] chooses: what the side wants most,
    /// to buy now or save for.
    fn pick(&self, jitter: &mut Jitter<'_>, keep: impl Fn(&Row) -> bool) -> Option<usize> {
        self.choose(jitter, |row| self.allowance.allows(&row.category, row.offer.price) && keep(row))
    }

    /// A random row that `keep` accepts: a category by its best row's value, then a row of it by value.
    fn choose(&self, jitter: &mut Jitter<'_>, keep: impl Fn(&Row) -> bool) -> Option<usize> {
        let mut by_category: BTreeMap<&str, Vec<(usize, f64)>> = BTreeMap::new();
        for (index, row) in self.rows.iter().enumerate().filter(|(_, row)| keep(row)) {
            by_category.entry(row.category.as_str()).or_default().push((index, self.value(row).powf(self.taste.focus)));
        }
        let categories: Vec<&Vec<(usize, f64)>> = by_category.values().collect();
        let best: Vec<f64> = categories.iter().map(|rows| rows.iter().map(|(_, value)| *value).fold(0.0, f64::max)).collect();
        let category = categories[jitter.draw(&best)?];
        let values: Vec<f64> = category.iter().map(|(_, value)| *value).collect();
        jitter.draw(&values).map(|choice| category[choice].0)
    }

    /// Buys the row at `index`.
    fn buy(&mut self, index: usize) {
        let row = &mut self.rows[index];
        self.left -= row.offer.price;
        self.allowance.bought(&row.category, row.offer.price, if let Need::Stock { pack, .. } = row.need { pack } else { 0 });
        if let Some(budgets) = &mut self.budgets {
            budgets.spend(&row.category, row.offer.price);
        }
        self.basket.picks.push(row.offer.clone());
        *self.category_buys.entry(row.category.clone()).or_default() += 1;
        if !row.bought() {
            self.rows.remove(index);
        }
    }
}

/// The AI's preference for the unit `item` (see [`UNIT_PREFERENCES`]).
pub(crate) fn preference(item: &Slug) -> f64 {
    UNIT_PREFERENCES.iter().find(|(id, _)| *id == item.as_str()).map_or(1.0, |(_, preference)| *preference)
}

/// The best owned, empty shipyard for a new ship: the one closest to the side's most valuable targets.
pub(crate) fn build_site(map: &Map, state: &State, goals: Goals, landing: Option<usize>) -> Option<usize> {
    let side = goals.side();
    let objectives = goals.objectives(map, state);
    let reach = |site: usize| objectives.iter().map(|objective| goal::priority(map, site, *objective)).fold(0.0, f64::max);
    map.planets()
        .filter(|site| owns_yard(map, state, side, *site) && !state.any_ship_at(*site) && Some(*site) != landing)
        .max_by(|a, b| reach(*a).total_cmp(&reach(*b)))
}

/// True when `side` owns the planet and may buy ships there.
fn owns_yard(map: &Map, state: &State, side: Side, planet: usize) -> bool {
    state.owner(planet) == Some(side) && map.builds_ships(planet)
}

/// A buyable row, or `None` when it is locked, finished, has no next rung, or the comeback bonus covers it (a hero
/// unlock, or a rung at or below the comeback's). A comeback hero spawn counts as stock.
fn row(item: &ShopItemView) -> Option<Row> {
    match item {
        ShopItemView::Unit { id, category, cost, owned, pack_size, unlock_mode, finished, lock_planet, comeback, .. } => {
            let need = if *unlock_mode { Need::Lasting } else { Need::Stock { owned: owned + comeback, pack: *pack_size } };
            let covered = *unlock_mode && *comeback > 0;
            (!finished && !covered && lock_planet.is_none())
                .then(|| Row { offer: Offer { item: id.clone(), price: cost.get() }, category: category.clone(), need })
        }
        ShopItemView::Upgrade { id, category, tiers, owned_index, finished, lock_planet, comeback_index, .. } => {
            let next = owned_index + 1;
            let rung = tiers.get(usize::try_from(next).ok()?)?;
            let covered = comeback_index.is_some_and(|rung| rung >= next);
            (!finished && !covered && lock_planet.is_none())
                .then(|| Row { offer: Offer { item: id.clone(), price: rung.price.get() }, category: category.clone(), need: Need::Rung(*owned_index) })
        }
    }
}

/// A price as a float; prices sit far below `u32::MAX`.
fn credits(price: u64) -> f64 {
    u32::try_from(price).map_or(f64::from(u32::MAX), f64::from)
}

/// Strength per credit of a category.
fn weight(category: &str) -> f64 {
    CATEGORY_WEIGHTS.iter().find(|(id, _)| *id == category).map_or(OTHER_WEIGHT, |(_, weight)| *weight)
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeMap;

    use gc_content::Side;
    use gc_domain::{ShopItemView, ShopView};
    use rand::SeedableRng;
    use rand_chacha::ChaCha8Rng;

    use gc_content::Slug;

    use super::{COVERED_NEED, MAX_PURCHASES, Offer, STOCKPILE_NEED, Taste, build_site, cover_need, preference, row, shopping, troop_need};
    use crate::fixture::{at, board};
    use crate::goal::Goals;
    use crate::jitter::Jitter;
    use crate::level::Awareness;
    use crate::allowance::Allowance;
    use super::Purse;
    use crate::usable::Usability;

    #[test]
    fn a_new_ship_goes_to_an_owned_shipyard_never_to_the_capital() {
        // spec-yard: side A owns its capital and the a2 shipyard; n1 is a neutral shipyard.
        let (map, state, _) = board("spec-yard", "all-planets", Side::A);
        let goals = Goals::new(&map, &state, Side::A, Awareness::Threats);
        assert_eq!(build_site(&map, &state, goals, None), Some(at(&map, "a2")));
        assert_eq!(build_site(&map, &state, goals, Some(at(&map, "a2"))), None, "the capital is no fallback");
    }

    #[test]
    fn a_side_with_only_a_capital_has_nowhere_to_build() {
        let (map, state, _) = board("classic", "all-planets", Side::A);
        let goals = Goals::new(&map, &state, Side::A, Awareness::Threats);
        assert_eq!(build_site(&map, &state, goals, None), None);
    }

    /// Knight's focus with no rubber-band pressure, an empty-handed opponent, and the usual buy cap.
    const KNIGHT: Taste = Taste { focus: 2.5, pressure: 0.0, enemy: 0.0, max_buys: MAX_PURCHASES };
    /// Draws per statistical check.
    const DRAWS: u64 = 300;

    /// The spec-line commander shop of side A, starting with empty stock.
    fn spec_shop() -> ShopView {
        let (_, _, view) = board("spec-line", "all-planets", Side::A);
        let mut shop = view.shop.expect("a commander sees its shop");
        for item in &mut shop.items {
            if let ShopItemView::Unit { owned, bot_owned, .. } = item {
                *owned = 0;
                *bot_owned = bot_owned.map(|_| 0);
            }
        }
        shop
    }

    /// The category of each shop row id.
    fn categories(shop: &ShopView) -> BTreeMap<String, String> {
        shop.items
            .iter()
            .map(|item| match item {
                ShopItemView::Unit { id, category, .. } | ShopItemView::Upgrade { id, category, .. } => (id.to_string(), category.clone()),
            })
            .collect()
    }

    /// Buys per category over DRAWS seeded turns of shopping with `budget` and `allowance`.
    fn buys_by_category(shop: &ShopView, allowance: Allowance, budget: u64, taste: Taste) -> BTreeMap<String, u32> {
        let category = categories(shop);
        let mut counts = BTreeMap::new();
        for seed in 0..DRAWS {
            let mut rng = ChaCha8Rng::seed_from_u64(seed);
            for pick in shopping(shop, &Usability::full(), allowance, budget, taste, Purse::Free, &mut Jitter::new(0.0, &mut rng)).picks {
                *counts.entry(category[pick.item().as_str()].clone()).or_default() += 1;
            }
        }
        counts
    }

    /// Sets the stock of every count-mode reinforcement row to `stock`, except `fresh`, which holds none.
    fn stock_reinforcements(shop: &mut ShopView, stock: u32, fresh: &str) {
        for item in &mut shop.items {
            if let ShopItemView::Unit { id, category, owned, .. } = item
                && category == "reinforcements"
            {
                *owned = if id.as_str() == fresh { 0 } else { stock };
            }
        }
    }

    #[test]
    fn shopping_stays_within_budget_and_the_turn_limit() {
        let shop = spec_shop();
        for seed in 0..50 {
            let mut rng = ChaCha8Rng::seed_from_u64(seed);
            let picks = shopping(&shop, &Usability::full(), Allowance::unlimited(), 20_000, KNIGHT, Purse::Free, &mut Jitter::new(0.0, &mut rng)).picks;
            let spent: u64 = picks.iter().map(Offer::price).sum();
            assert!(spent <= 20_000 && !picks.is_empty() && picks.len() <= MAX_PURCHASES, "spent {spent} on {picks:?}");
        }
        let mut rng = ChaCha8Rng::seed_from_u64(1);
        assert!(shopping(&shop, &Usability::full(), Allowance::unlimited(), 0, KNIGHT, Purse::Free, &mut Jitter::new(0.0, &mut rng)).picks.is_empty(), "nothing is affordable with 0");
    }

    #[test]
    fn an_empty_stock_buys_one_battle_of_troops_first() {
        let shop = spec_shop();
        for seed in 0..50 {
            let mut rng = ChaCha8Rng::seed_from_u64(seed);
            let picks = shopping(&shop, &Usability::full(), Allowance::empty_stock(), 3_000, KNIGHT, Purse::Free, &mut Jitter::new(0.0, &mut rng)).picks;
            let category = categories(&shop);
            assert_eq!(category[picks[0].item().as_str()], "reinforcements", "troops come first: {picks:?}");
        }
    }

    #[test]
    fn one_battle_of_troops_is_one_pack_whatever_the_pack_size() {
        for pack in [6, 10, 16] {
            let mut shop = spec_shop();
            for item in &mut shop.items {
                if let ShopItemView::Unit { category, owned, pack_size, unlock_mode: false, .. } = item
                    && category == "reinforcements"
                {
                    (*pack_size, *owned) = (pack, 0);
                }
            }
            let empty = Allowance::new(&shop, &BTreeMap::new());
            assert_eq!(empty.reserve(), pack, "one pack covers a battle");
            assert!(empty.short(), "an empty stock is short");
            let row = shop.items.iter_mut().find_map(|item| match item {
                ShopItemView::Unit { category, owned, unlock_mode: false, .. } if category == "reinforcements" => Some(owned),
                _ => None,
            });
            *row.expect("arrange: a reinforcement row") = pack;
            assert!(!Allowance::new(&shop, &BTreeMap::new()).short(), "one pack in stock covers a battle of {pack}");
        }
    }

    #[test]
    fn a_full_troop_reserve_is_all_but_never_added_to_and_heroes_least() {
        let shop = spec_shop();
        for (taste, most) in [(KNIGHT, 0.0), (Taste { pressure: 1.0, enemy: 1.0, ..KNIGHT }, 0.1)] {
            let counts = buys_by_category(&shop, Allowance::unlimited(), 3_000, taste);
            let of = |category: &str| counts.get(category).copied().unwrap_or(0);
            let share = f64::from(of("reinforcements")) / f64::from(counts.values().sum::<u32>().max(1));
            assert!(share <= most, "troops past a full reserve stay at most {most} of buys, even losing to a stocked opponent: {counts:?}");
            assert!(of("upgrades") > 0 && of("vehicles") > 0, "the money goes to the other categories: {counts:?}");
            assert!(of("heroes") < of("vehicles"), "heroes are the rarest buy: {counts:?}");
        }
    }

    #[test]
    fn short_troops_wait_for_their_savings_until_they_are_boosted() {
        use gc_domain::{Credits, TurnClose, TurnRecord};
        let shop = spec_shop();
        let pack = Allowance::new(&shop, &BTreeMap::new()).reserve();
        let budget = 20_000;
        let phase = |turn: u32, before: u32, after: u32, wealth: u64| TurnRecord {
            turn,
            troops_before: before,
            closed: Some(TurnClose { troops: after, wealth: Credits::new(wealth), troops_spent: Credits::ZERO }),
        };
        let troop_buys = |ledger: &[TurnRecord]| {
            (0..20)
                .map(|seed| {
                    let mut rng = ChaCha8Rng::seed_from_u64(seed);
                    let purse = Purse::Budgeted { spent: &BTreeMap::new(), ledger };
                    let picks = shopping(&shop, &Usability::full(), Allowance::new(&shop, &BTreeMap::new()), budget, KNIGHT, purse, &mut Jitter::new(0.0, &mut rng)).picks;
                    let category = categories(&shop);
                    picks.iter().filter(|pick| category[pick.item().as_str()] == "reinforcements").count()
                })
                .sum::<usize>()
        };
        let drained = [phase(1, pack, pack, budget - 10)];
        assert_eq!(troop_buys(&drained), 0, "a battle just drained the troops: they rebuild only from new savings");
        let long = [phase(1, pack, pack, budget - 30), phase(2, 0, 0, budget - 20), phase(3, 0, 0, budget - 10)];
        assert!(troop_buys(&long) >= 20, "two short phases on, the free credits and the other savings rebuild them");
    }

    #[test]
    fn a_reserve_grows_past_one_battle_more_slowly_with_each_pack() {
        let shop = spec_shop();
        let pack = crate::allowance::TEST_PACK;
        let share = |stock: u32| {
            let counts = buys_by_category(&shop, Allowance::stocked(stock), 3_000, KNIGHT);
            f64::from(counts.get("reinforcements").copied().unwrap_or(0)) / f64::from(counts.values().sum::<u32>().max(1))
        };
        let (one, two, full) = (share(pack), share(2 * pack), share(3 * pack));
        assert!(one > 0.05, "a side covering one battle still adds to its reserve: {one}");
        assert!(one > two && two > full, "each pack held past the floor makes the next less wanted: {one} {two} {full}");
        assert!((troop_need(pack, pack, 3 * pack) - STOCKPILE_NEED).abs() < 1e-9 && (troop_need(2 * pack, pack, 3 * pack) - STOCKPILE_NEED / 2.0).abs() < 1e-9);
    }

    #[test]
    fn troop_need_drops_to_a_sliver_once_a_battle_is_covered() {
        let cover = crate::allowance::TEST_PACK;
        assert!((cover_need(0, cover) - 1.0).abs() < f64::EPSILON && (cover_need(cover - 1, cover) - 1.0).abs() < f64::EPSILON);
        assert!(cover_need(cover, cover) <= COVERED_NEED && cover_need(2 * cover, cover) < cover_need(cover, cover));
    }

    #[test]
    fn stock_spreads_buys_across_reinforcement_types() {
        let mut shop = spec_shop();
        let reinforcements: Vec<String> = categories(&shop).into_iter().filter(|(_, category)| category == "reinforcements").map(|(id, _)| id).collect();
        assert!(reinforcements.len() >= 2, "arrange: two reinforcement rows, got {reinforcements:?}");
        // A unit the AI neither favours nor shuns, so only its empty stock sets it apart.
        let fresh = reinforcements.iter().find(|id| (preference(&Slug::parse(id).expect("a shop id is a slug")) - 1.0).abs() < f64::EPSILON).expect("arrange: a neutral trooper").clone();
        stock_reinforcements(&mut shop, 30, &fresh);
        let mut fresh_buys = 0;
        let mut stocked_buys = 0;
        for seed in 0..DRAWS {
            let mut rng = ChaCha8Rng::seed_from_u64(seed);
            for pick in shopping(&shop, &Usability::full(), Allowance::empty_stock(), 3_000, KNIGHT, Purse::Free, &mut Jitter::new(0.0, &mut rng)).picks {
                if pick.item().as_str() == fresh {
                    fresh_buys += 1;
                } else if reinforcements.iter().any(|id| id == pick.item().as_str()) {
                    stocked_buys += 1;
                }
            }
        }
        assert!(fresh_buys > stocked_buys, "the empty type {fresh} ({fresh_buys}) beats the stocked ones ({stocked_buys})");
    }

    #[test]
    fn a_less_preferred_trooper_is_bought_less_often() {
        let shop = spec_shop();
        let troopers: Vec<Slug> = shop
            .items
            .iter()
            .filter_map(|item| match item {
                ShopItemView::Unit { id, category, unlock_mode: false, .. } if category == "reinforcements" => Some(id.clone()),
                _ => None,
            })
            .collect();
        let mut counts: BTreeMap<Slug, u32> = BTreeMap::new();
        for seed in 0..DRAWS {
            let mut rng = ChaCha8Rng::seed_from_u64(seed);
            for pick in shopping(&shop, &Usability::full(), Allowance::empty_stock(), 3_000, KNIGHT, Purse::Free, &mut Jitter::new(0.0, &mut rng)).picks {
                *counts.entry(pick.item().clone()).or_default() += 1;
            }
        }
        let mut pairs = 0;
        for liked in &troopers {
            for other in troopers.iter().filter(|other| preference(other) < preference(liked)) {
                pairs += 1;
                let (more, fewer) = (counts.get(liked).copied().unwrap_or(0), counts.get(other).copied().unwrap_or(0));
                assert!(fewer < more, "{other} ({fewer}) is bought less than {liked} ({more})");
            }
        }
        assert!(pairs > 0, "arrange: troopers with different preferences in {troopers:?}");
    }

    #[test]
    fn a_stocked_opponent_tilts_troop_buys_toward_the_dearer_ones() {
        let shop = spec_shop();
        let prices: BTreeMap<String, u64> = shop
            .items
            .iter()
            .filter_map(|item| match item {
                ShopItemView::Unit { id, category, cost, .. } if category == "reinforcements" => Some((id.to_string(), cost.get())),
                _ => None,
            })
            .collect();
        let mut distinct: Vec<u64> = prices.values().copied().collect();
        distinct.sort_unstable();
        distinct.dedup();
        assert!(distinct.len() >= 2, "arrange: reinforcement rows at two prices, got {prices:?}");
        // Mean price of the reinforcements bought from an empty stock.
        let mean_price = |taste: Taste| {
            let (mut count, mut spent) = (0u32, 0u64);
            for seed in 0..DRAWS {
                let mut rng = ChaCha8Rng::seed_from_u64(seed);
                for pick in shopping(&shop, &Usability::full(), Allowance::empty_stock(), 3_000, taste, Purse::Free, &mut Jitter::new(0.0, &mut rng)).picks {
                    if prices.contains_key(pick.item().as_str()) {
                        count += 1;
                        spent += pick.price();
                    }
                }
            }
            u32::try_from(spent / u64::from(count.max(1))).unwrap_or(u32::MAX)
        };
        let calm_price = mean_price(KNIGHT);
        let wary_price = mean_price(Taste { enemy: 1.0, ..KNIGHT });
        assert!(wary_price > calm_price, "mean reinforcement price {calm_price} rises to {wary_price} against a stocked opponent");
    }

    #[test]
    fn the_buy_cap_limits_a_turns_buys() {
        // Past one battle's worth a big budget buys only what is still needed, so a low cap is what binds here.
        let shop = spec_shop();
        let mut rng = ChaCha8Rng::seed_from_u64(3);
        let usual = shopping(&shop, &Usability::full(), Allowance::empty_stock(), 1_000_000, KNIGHT, Purse::Free, &mut Jitter::new(0.0, &mut rng)).picks;
        let mut rng = ChaCha8Rng::seed_from_u64(3);
        let capped = shopping(&shop, &Usability::full(), Allowance::empty_stock(), 1_000_000, Taste { max_buys: 2, ..KNIGHT }, Purse::Free, &mut Jitter::new(0.0, &mut rng)).picks;
        assert!(usual.len() > 2 && usual.len() <= MAX_PURCHASES, "the usual cap bought {}", usual.len());
        assert_eq!(capped.len(), 2);
    }

    #[test]
    fn a_sharper_focus_buys_fewer_heroes() {
        let shop = spec_shop();
        // 4000 affords a hero alongside other rows; with more, every row worth buying fits and focus stops mattering.
        let heroes = |focus: f64| buys_by_category(&shop, Allowance::unlimited(), 4_000, Taste { focus, ..KNIGHT }).get("heroes").copied().unwrap_or(0);
        assert!(heroes(4.0) < heroes(1.0), "master's focus buys fewer heroes than padawan's");
    }

    #[test]
    fn finished_and_locked_rows_are_not_offered() {
        let (_, _, view) = board("spec-bonus", "all-planets", Side::A);
        let shop = view.shop.as_ref().expect("a commander sees its shop");
        let closed = |item: &ShopItemView| match item {
            ShopItemView::Unit { finished, lock_planet, .. } | ShopItemView::Upgrade { finished, lock_planet, .. } => *finished || lock_planet.is_some(),
        };
        assert!(shop.items.iter().any(closed), "the bonus galaxy locks a row");
        assert!(shop.items.iter().filter(|item| closed(item)).all(|item| row(item).is_none()));
    }
}
