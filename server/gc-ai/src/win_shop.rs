//! Win-chance shopping: each buy is worth how much it raises the side's chance of winning the next battle under the
//! odds model ([`crate::odds`]), against the opponent's stock as it stands, per credit. A row's strength grows with
//! the square root of what its stock cost, so more of one unit adds less each time and buys spread across types on
//! their own. Upgrade rungs and unlock-mode units add the model's fixed strengths and, since battles do not spend them,
//! count over [`LASTING_BATTLES`] battles, while the side's upgrade allowance allows them. Troops come first and the
//! side saves only for one target (see `saving`).

use std::collections::BTreeMap;

use gc_domain::{ShopItemView, ShopView};

use crate::allowance::Allowance;
use crate::jitter::Jitter;
use crate::odds;
use crate::saving::{self, Basket, Saving};
use crate::spend::{self, Offer};
use crate::usable::Usability;

/// Reinforcements category id.
const REINFORCEMENTS: &str = "reinforcements";
/// Battles a lasting buy (an upgrade rung or an unlocked unit) is valued over; a stock pack is spent in about one.
const LASTING_BATTLES: f64 = 8.0;


/// How a planner shops by win chance.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Manner {
    /// Exponent on each row's value before the draw: higher favors the best rows.
    pub(crate) focus: f64,
    /// Most rows bought this turn.
    pub(crate) max_buys: usize,
    /// Whether and how far the side saves for a target.
    pub(crate) saving: Saving,
}

/// What one buy of a row adds to the side's strength.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Gain {
    /// A count-mode unit holding `spawns` at `per_spawn` credits each; a buy adds `pack` spawns.
    Stock { spawns: f64, pack: f64, per_spawn: f64 },
    /// The next rung of an upgrade worth this much strength; one rung per turn, since the next price is not the one
    /// after.
    Rung(f64),
    /// An unlock-mode unit worth this much strength once unlocked; bought once.
    Unlock(f64),
}

impl Gain {
    /// Strength one more buy adds.
    fn strength(self) -> f64 {
        match self {
            Gain::Stock { spawns, pack, per_spawn } => odds::unit_strength(spawns + pack, per_spawn) - odds::unit_strength(spawns, per_spawn),
            Gain::Rung(strength) | Gain::Unlock(strength) => strength,
        }
    }

    /// Battles the buy is expected to help in: one for stock, which a battle spends, [`LASTING_BATTLES`] for the rest.
    fn battles(self) -> f64 {
        match self {
            Gain::Stock { .. } => 1.0,
            Gain::Rung(_) | Gain::Unlock(_) => LASTING_BATTLES,
        }
    }
}

/// A pack's spawns, held as a float by the model, back as a count.
#[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "a pack is a small whole number of spawns")]
fn pack_spawns(pack: f64) -> u32 {
    pack.round() as u32
}

/// A buyable row the model values.
#[derive(Debug, Clone, PartialEq)]
struct Row {
    offer: Offer,
    category: String,
    gain: Gain,
}

/// A turn's shopping within `budget`, at most `max_buys` rows, saving as `manner` says, in three steps (see `saving`): reinforcement packs
/// until the stock covers a battle, then the target bought first or its price kept, then the rest. Each buy is drawn
/// at random: first a category by the value of its best affordable row, then a row of it, each by value per credit
/// raised to `focus`. Values are recomputed after every buy from the side's new strength. A row's strength counts only
/// by `usability`'s share of its category, the chance the coming battles let the side use it; upgrades are offered
/// only while `allowance` allows them.
pub(crate) fn shopping(
    shop: &ShopView,
    enemy: Option<&ShopView>,
    usability: &Usability,
    allowance: Allowance,
    budget: u64,
    manner: Manner,
    jitter: &mut Jitter<'_>,
) -> Basket {
    let mut cart = Cart {
        rows: shop.items.iter().filter_map(row).collect(),
        usability,
        allowance,
        manner,
        ours: odds::strength(shop),
        theirs: enemy.map_or(0.0, odds::strength),
        left: budget,
        basket: Basket::default(),
    };
    while cart.allowance.short() && cart.room() {
        let Some(drawn) = cart.draw(jitter, |row| row.category == REINFORCEMENTS) else { break };
        cart.buy(drawn);
    }
    let open: Vec<(usize, u64, f64)> =
        cart.rows.iter().enumerate().filter(|(_, row)| cart.open(row)).map(|(index, row)| (index, row.offer.price(), cart.value(row))).collect();
    if let Some((index, price)) = saving::target(&open, cart.left, manner.saving) {
        if price <= cart.left {
            if cart.room() {
                cart.buy(index);
            }
        } else {
            cart.basket.kept = cart.left;
            cart.left = 0;
        }
    }
    while cart.room() {
        let Some(drawn) = cart.draw(jitter, |_| true) else { break };
        cart.buy(drawn);
    }
    cart.basket
}

/// One turn's win-chance shopping in progress.
struct Cart<'a> {
    rows: Vec<Row>,
    usability: &'a Usability,
    allowance: Allowance,
    manner: Manner,
    /// The side's strength with this turn's buys.
    ours: f64,
    /// The opponent's strength.
    theirs: f64,
    /// Credits still to spend.
    left: u64,
    basket: Basket,
}

impl Cart<'_> {
    /// True while the turn may buy another row.
    fn room(&self) -> bool {
        self.basket.picks.len() < self.manner.max_buys
    }

    /// True when the side may buy `row` at all (the upgrade allowance).
    fn open(&self, row: &Row) -> bool {
        self.allowance.allows(&row.category, row.offer.price())
    }

    /// Win chance `row` adds per credit, over the battles it lasts, times the AI's preference for a reinforcement.
    fn value(&self, row: &Row) -> f64 {
        let now = odds::chance(self.ours, self.theirs);
        let preference = if row.category == REINFORCEMENTS { spend::preference(row.offer.item()) } else { 1.0 };
        (odds::chance(self.ours + self.usability.of(&row.category) * row.gain.strength(), self.theirs) - now) * row.gain.battles() * preference
            / price(row.offer.price())
    }

    /// A random affordable, open row worth something that `keep` accepts: a category by its best row's value, then a
    /// row of it.
    fn draw(&self, jitter: &mut Jitter<'_>, keep: impl Fn(&Row) -> bool) -> Option<usize> {
        let mut by_category: BTreeMap<&str, Vec<(usize, f64)>> = BTreeMap::new();
        for (index, row) in self.rows.iter().enumerate().filter(|(_, row)| row.offer.price() <= self.left && self.open(row) && keep(row)) {
            let worth = self.value(row);
            if worth > 0.0 {
                by_category.entry(row.category.as_str()).or_default().push((index, worth.powf(self.manner.focus)));
            }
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
        self.left -= row.offer.price();
        self.allowance.bought(&row.category, row.offer.price(), if let Gain::Stock { pack, .. } = row.gain { pack_spawns(pack) } else { 0 });
        self.ours += self.usability.of(&row.category) * row.gain.strength();
        self.basket.picks.push(row.offer.clone());
        match &mut row.gain {
            Gain::Stock { spawns, pack, .. } => *spawns += *pack,
            Gain::Rung(_) | Gain::Unlock(_) => {
                self.rows.remove(index);
            }
        }
    }
}

/// A buyable row the model values, or `None` when it is locked, finished, worth no strength, or covered by the comeback
/// bonus (a hero unlock, or a rung at or below the comeback's). A comeback hero spawn counts as stock.
fn row(item: &ShopItemView) -> Option<Row> {
    match item {
        ShopItemView::Unit { id, category, cost, owned, pack_size, comeback, unlock_mode: false, finished: false, lock_planet: None, .. } => {
            Some(Row {
                offer: Offer::new(id.clone(), cost.get()),
                category: category.clone(),
                gain: Gain::Stock {
                    spawns: f64::from(owned + comeback),
                    pack: f64::from(*pack_size),
                    per_spawn: odds::per_spawn(cost.get(), *pack_size),
                },
            })
        }
        ShopItemView::Unit { id, category, cost, comeback: 0, unlock_mode: true, unlimited: false, finished: false, lock_planet: None, .. } => {
            Some(Row { offer: Offer::new(id.clone(), cost.get()), category: category.clone(), gain: Gain::Unlock(odds::unlock_strength(cost.get())) })
        }
        ShopItemView::Upgrade { id, category, tiers, owned_index, comeback_index, finished: false, lock_planet: None, .. } => {
            let strength = odds::rung_strength(id.as_str());
            let next = owned_index + 1;
            let rung = tiers.get(usize::try_from(next).ok()?)?;
            let covered = comeback_index.is_some_and(|rung| rung >= next);
            (strength > 0.0 && !covered).then(|| Row { offer: Offer::new(id.clone(), rung.price.get()), category: category.clone(), gain: Gain::Rung(strength) })
        }
        _ => None,
    }
}

/// A price as a float; prices sit far below `u32::MAX`.
fn price(credits: u64) -> f64 {
    u32::try_from(credits).map_or(f64::from(u32::MAX), f64::from).max(1.0)
}

#[cfg(test)]
mod tests {
    use gc_content::Side;
    use gc_domain::{ShopItemView, ShopView};
    use rand::SeedableRng;
    use rand_chacha::ChaCha8Rng;

    use super::shopping;
    use crate::fixture::board;
    use crate::jitter::Jitter;
    use crate::spend::Offer;
    use crate::usable::Usability;
    use super::Manner;
    use crate::allowance::Allowance;
    use crate::saving::{Basket, Saving};

    /// Knight's shop focus.
    const FOCUS: f64 = 2.5;

    /// Side `side`'s commander shop on the spec-line galaxy, starting with empty stock.
    fn shop(side: Side) -> ShopView {
        let (_, _, view) = board("spec-line", "all-planets", side);
        let mut shop = view.shop.expect("a commander sees its shop");
        for item in &mut shop.items {
            if let ShopItemView::Unit { owned, bot_owned, .. } = item {
                *owned = 0;
                *bot_owned = bot_owned.map(|_| 0);
            }
        }
        shop
    }

    /// One seeded turn of shopping with `budget` against `enemy`, under `allowance` and `saving`.
    fn basket(ours: &ShopView, enemy: &ShopView, budget: u64, seed: u64, allowance: Allowance, saving: Saving) -> Basket {
        let mut rng = ChaCha8Rng::seed_from_u64(seed);
        shopping(ours, Some(enemy), &Usability::full(), allowance, budget, Manner { focus: FOCUS, max_buys: 30, saving }, &mut Jitter::new(0.0, &mut rng))
    }

    /// The rows one seeded turn buys with `budget` against `enemy`, never saving and with upgrades always open.
    fn buys(ours: &ShopView, enemy: &ShopView, budget: u64, seed: u64) -> Vec<Offer> {
        basket(ours, enemy, budget, seed, Allowance::unlimited(), Saving::never()).picks
    }

    /// `side`'s shop with deep stock on every unit row at 300 a pack, the next gun-tier rung at 800, and every other
    /// lasting row finished.
    fn stocked_with_a_dear_gun_rung(side: Side) -> ShopView {
        let mut ours = shop(side);
        for item in &mut ours.items {
            match item {
                ShopItemView::Unit { cost, owned, unlock_mode: false, .. } => {
                    *cost = gc_domain::Credits::new(300);
                    *owned = 2_000;
                }
                ShopItemView::Upgrade { id, tiers, owned_index, .. } if id.as_str() == "gun-tier" => {
                    *owned_index = 0;
                    if let Some(next) = tiers.get_mut(1) {
                        next.price = gc_domain::Credits::new(800);
                    }
                }
                ShopItemView::Upgrade { finished, .. } | ShopItemView::Unit { finished, unlock_mode: true, .. } => *finished = true,
            }
        }
        ours
    }

    /// Category of the shop row `id`.
    fn category_of(shop: &ShopView, id: &str) -> String {
        shop.items
            .iter()
            .find_map(|item| match item {
                ShopItemView::Unit { id: row, category, .. } | ShopItemView::Upgrade { id: row, category, .. } if row.as_str() == id => Some(category.clone()),
                _ => None,
            })
            .expect("a bought row is in the shop")
    }

    #[test]
    fn buys_stay_within_budget_and_spread_across_unit_types() {
        let (ours, theirs) = (shop(Side::A), shop(Side::B));
        let picks = buys(&ours, &theirs, 20_000, 1);
        let spent: u64 = picks.iter().map(Offer::price).sum();
        assert!(spent <= 20_000 && !picks.is_empty(), "spent {spent} on {picks:?}");
        let mut distinct: Vec<&str> = picks.iter().map(|pick| pick.item().as_str()).collect();
        distinct.sort_unstable();
        distinct.dedup();
        assert!(distinct.len() >= 3, "diminishing returns spread a big budget over types: {picks:?}");
    }

    #[test]
    fn every_upgrade_ladder_gets_bought() {
        let (ours, theirs) = (shop(Side::A), shop(Side::B));
        let mut upgrades = std::collections::BTreeSet::new();
        for seed in 0..100 {
            for pick in buys(&ours, &theirs, 20_000, seed) {
                if category_of(&ours, pick.item().as_str()) == "upgrades" {
                    upgrades.insert(pick.item().to_string());
                }
            }
        }
        for upgrade in ["gun-tier", "gun-attachments", "star-level", "star-unlocks"] {
            assert!(upgrades.contains(upgrade), "{upgrade} is never bought; bought {upgrades:?}");
        }
    }

    #[test]
    fn a_side_short_of_troops_buys_reinforcements_first_and_keeps_nothing() {
        let (ours, theirs) = (shop(Side::A), shop(Side::B));
        let allowance = Allowance::new(&ours, &std::collections::BTreeMap::new());
        assert!(allowance.short(), "arrange: no stock");
        for seed in 0..20 {
            let turn = basket(&ours, &theirs, 2_000, seed, allowance, Saving::new(5_000.0, true));
            let first = turn.picks.first().expect("2000 buys a pack");
            assert_eq!(category_of(&ours, first.item().as_str()), "reinforcements", "seed {seed}: {:?}", turn.picks);
        }
    }

    #[test]
    fn a_stocked_side_keeps_a_dear_targets_price_and_buys_it_once_affordable() {
        let (ours, theirs) = (stocked_with_a_dear_gun_rung(Side::A), stocked_with_a_dear_gun_rung(Side::B));
        let saving = Saving::new(500.0, true);
        let waiting = basket(&ours, &theirs, 500, 1, Allowance::unlimited(), saving);
        assert!(waiting.picks.is_empty() && waiting.kept == 500, "keeps 500 toward the 800 rung: {waiting:?}");
        let ready = basket(&ours, &theirs, 900, 1, Allowance::unlimited(), saving);
        assert_eq!(ready.picks.first().map(|pick| pick.item().as_str()), Some("gun-tier"), "{ready:?}");
        assert!(!basket(&ours, &theirs, 500, 1, Allowance::unlimited(), Saving::never()).picks.is_empty(), "a spender spends");
    }

    #[test]
    fn a_target_past_four_turns_of_income_is_not_saved_for() {
        let (ours, theirs) = (stocked_with_a_dear_gun_rung(Side::A), stocked_with_a_dear_gun_rung(Side::B));
        let turn = basket(&ours, &theirs, 500, 1, Allowance::unlimited(), Saving::new(150.0, true));
        assert_eq!(turn.kept, 0, "800 is past four turns of 150: {turn:?}");
    }

    #[test]
    fn a_comeback_side_buys_no_gun_rung_or_hero_unlock_the_bonus_covers() {
        let (mut ours, theirs) = (shop(Side::A), shop(Side::B));
        let mut heroes = Vec::new();
        for item in &mut ours.items {
            match item {
                ShopItemView::Upgrade { id, tiers, comeback_index, .. } if id.as_str() == "gun-tier" => {
                    *comeback_index = Some(u32::try_from(tiers.len() - 1).unwrap());
                }
                ShopItemView::Unit { id, category, unlock_mode, comeback, .. } if category == "heroes" => {
                    *unlock_mode = true;
                    *comeback = 1;
                    heroes.push(id.to_string());
                }
                _ => {}
            }
        }
        assert!(!heroes.is_empty(), "arrange: hero rows");
        for seed in 0..100 {
            for pick in buys(&ours, &theirs, 20_000, seed) {
                assert_ne!(pick.item().as_str(), "gun-tier", "seed {seed}");
                assert!(!heroes.contains(&pick.item().to_string()), "seed {seed}: bought {}", pick.item());
            }
        }
    }

}
