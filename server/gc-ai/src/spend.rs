//! Spending: where to build a ship, and which shop rows buy the most battle strength per credit.
//!
//! Item value is the content price weighted by category: rows of a category buy about the same strength per
//! credit, lasting rows (unlocks, upgrade rungs) are worth more, and a row is worth less the more of it is in stock.

use gc_content::{Side, Slug};
use gc_domain::{ShopItemView, ShopView};

use crate::goal::{self, Goals};
use crate::jitter::Jitter;
use crate::map::Map;
use crate::state::State;

/// Strength per credit by shop category id. Ids come from shop-rules content; unknown categories count as 1.
const CATEGORY_WEIGHTS: [(&str, f64); 4] = [("upgrades", 1.2), ("heroes", 1.0), ("vehicles", 0.9), ("reinforcements", 0.8)];
/// Extra value of rows that are never used up: unlock-mode units and upgrade rungs.
const LASTING_BONUS: f64 = 1.5;
/// Value lost per spawn already in stock: at 4 spawns the next copy is worth half.
const STOCK_FALLOFF: f64 = 0.25;
/// Most shop rows bought in one turn, so a turn's purchase news stays short.
const MAX_PURCHASES: usize = 6;

/// One shop row the side can buy now.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Offer {
    item: Slug,
    price: u64,
    value: f64,
}

impl Offer {
    /// The row's item id.
    pub(crate) fn item(&self) -> &Slug {
        &self.item
    }

    /// Its live price.
    pub(crate) fn price(&self) -> u64 {
        self.price
    }
}

/// Shop rows to buy within `budget`: the best value per credit first, each row once.
pub(crate) fn shopping(shop: &ShopView, budget: u64, jitter: &mut Jitter<'_>) -> Vec<Offer> {
    let mut offers: Vec<(f64, Offer)> = shop.items.iter().filter_map(offer).map(|offer| (jitter.stretch(offer.value), offer)).collect();
    offers.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut left = budget;
    let mut picks = Vec::new();
    for (_, offer) in offers {
        if picks.len() == MAX_PURCHASES {
            break;
        }
        if offer.price <= left {
            left -= offer.price;
            picks.push(offer);
        }
    }
    picks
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

/// True when `side` holds at least one shipyard it can build at, free or not; capitals do not count.
pub(crate) fn holds_a_yard(map: &Map, state: &State, side: Side) -> bool {
    map.planets().any(|planet| owns_yard(map, state, side, planet))
}

/// True when `side` owns the planet and may buy ships there.
fn owns_yard(map: &Map, state: &State, side: Side, planet: usize) -> bool {
    state.owner(planet) == Some(side) && map.builds_ships(planet)
}

/// True when a battle is likely this turn: the planned landing is an attack, or an enemy ship borders our worlds.
pub(crate) fn battle_near(map: &Map, state: &State, goals: Goals, landing: Option<usize>) -> bool {
    let side = goals.side();
    let enemy = side.opponent();
    let attack = landing.is_some_and(|to| state.ship_at(enemy, to) || state.owner(to) == Some(enemy));
    let reach = state.reach(map, enemy);
    attack || map.planets().any(|planet| state.owner(planet) == Some(side) && reach[planet] <= 1)
}

/// A buyable row and its value, or `None` when it is locked, finished, or has no next rung.
fn offer(item: &ShopItemView) -> Option<Offer> {
    match item {
        ShopItemView::Unit { id, category, cost, owned, unlock_mode, finished, lock_planet, .. } => {
            let lasting = if *unlock_mode { LASTING_BONUS } else { 1.0 };
            let value = weight(category) * lasting / (1.0 + STOCK_FALLOFF * f64::from(*owned));
            (!finished && lock_planet.is_none()).then(|| Offer { item: id.clone(), price: cost.get(), value })
        }
        ShopItemView::Upgrade { id, category, tiers, owned_index, finished, lock_planet, .. } => {
            let next = tiers.get(usize::try_from(*owned_index).ok()? + 1)?;
            let value = weight(category) * LASTING_BONUS;
            (!finished && lock_planet.is_none()).then(|| Offer { item: id.clone(), price: next.price.get(), value })
        }
    }
}

/// Strength per credit of a category.
fn weight(category: &str) -> f64 {
    CATEGORY_WEIGHTS.iter().find(|(id, _)| *id == category).map_or(1.0, |(_, weight)| *weight)
}

#[cfg(test)]
mod tests {
    use gc_content::Side;
    use gc_domain::ShopItemView;
    use rand::SeedableRng;
    use rand_chacha::ChaCha8Rng;

    use super::{Offer, build_site, holds_a_yard, offer, shopping};
    use crate::fixture::{at, board};
    use crate::goal::Goals;
    use crate::jitter::Jitter;
    use crate::level::Awareness;

    #[test]
    fn a_new_ship_goes_to_an_owned_shipyard_never_to_the_capital() {
        // spec-yard: side A owns its capital and the a2 shipyard; n1 is a neutral shipyard.
        let (map, state, _) = board("spec-yard", "all-planets", Side::A);
        let goals = Goals::new(&map, &state, Side::A, Awareness::Threats);
        assert!(holds_a_yard(&map, &state, Side::A));
        assert_eq!(build_site(&map, &state, goals, None), Some(at(&map, "a2")));
        assert_eq!(build_site(&map, &state, goals, Some(at(&map, "a2"))), None, "the capital is no fallback");
    }

    #[test]
    fn a_side_with_only_a_capital_has_nowhere_to_build() {
        let (map, state, _) = board("classic", "all-planets", Side::A);
        let goals = Goals::new(&map, &state, Side::A, Awareness::Threats);
        assert!(!holds_a_yard(&map, &state, Side::A));
        assert_eq!(build_site(&map, &state, goals, None), None);
    }

    #[test]
    fn shopping_stays_within_budget_and_buys_each_row_once() {
        let (_, _, view) = board("spec-line", "all-planets", Side::A);
        let shop = view.shop.as_ref().expect("a commander sees its shop");
        let mut rng = ChaCha8Rng::seed_from_u64(1);
        let picks = shopping(shop, 2_000, &mut Jitter::new(0.0, &mut rng));
        let spent: u64 = picks.iter().map(Offer::price).sum();
        assert!(spent <= 2_000 && !picks.is_empty(), "spent {spent} on {picks:?}");
        let mut items: Vec<_> = picks.iter().map(Offer::item).collect();
        items.sort();
        items.dedup();
        assert_eq!(items.len(), picks.len());
    }

    #[test]
    fn finished_and_locked_rows_are_not_offered() {
        let (_, _, view) = board("spec-bonus", "all-planets", Side::A);
        let shop = view.shop.as_ref().expect("a commander sees its shop");
        let closed = |item: &ShopItemView| match item {
            ShopItemView::Unit { finished, lock_planet, .. } | ShopItemView::Upgrade { finished, lock_planet, .. } => *finished || lock_planet.is_some(),
        };
        assert!(shop.items.iter().any(closed), "the bonus galaxy locks a row");
        assert!(shop.items.iter().filter(|item| closed(item)).all(|item| offer(item).is_none()));
    }
}
