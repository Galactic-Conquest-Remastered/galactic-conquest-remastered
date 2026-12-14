//! How much of the shop upgrades may take: troops come first, so upgrades may hold at most [`UPGRADE_SHARE`] of
//! everything the side has spent in the shop over the campaign, and only the credits beyond a covered troop reserve
//! go to them freely. The share grows the allowance with the campaign whatever its length, keeps the opening turns on
//! troops (the first rung waits for three times its price in other buys), and lets excess income (a cruel factor,
//! trade hubs) reach upgrades once a battle's worth of troops is in stock. Troops are more fun to fight than upgrade
//! stats, so this holds even where upgrades would be the stronger buy.

use std::collections::BTreeMap;

use gc_content::Slug;
use gc_domain::{ShopItemView, ShopView};

/// Most upgrades may take of the side's lifetime shop spending, unless its troop reserve is covered.
const UPGRADE_SHARE: f64 = 0.25;
/// Packs of reinforcements a side may stock past which it saves and buys no more troops (user, 2026-12-13): a side
/// that loses few troops builds a reserve up to this, for the player to wear down.
const RESERVE_PACKS: u32 = 3;
/// Upgrades category id.
const UPGRADES: &str = "upgrades";
/// Reinforcements category id.
const REINFORCEMENTS: &str = "reinforcements";

/// A side's upgrade allowance as one turn's shopping goes on.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Allowance {
    /// Credits spent on upgrades over the campaign, this turn's buys included.
    upgrades: u64,
    /// Credits spent in the shop over the campaign, this turn's buys included.
    total: u64,
    /// Reinforcement spawns in stock, this turn's buys included.
    stock: u32,
    /// Reinforcement spawns that cover one battle: one plain pack, the smallest pack a reinforcement row adds, so it
    /// follows the balance's pack size (10 bot spawns by default) and recruitment-center extras are not asked for
    /// (user, 2026-12-13). Zero when the side has no reinforcement to buy, so it is never short.
    reserve: u32,
}

impl Allowance {
    /// The allowance of a side whose shop is `shop` and which has spent `spent` credits on each row so far.
    pub(crate) fn new(shop: &ShopView, spent: &BTreeMap<Slug, u64>) -> Self {
        let mut allowance = Allowance { upgrades: 0, total: 0, stock: 0, reserve: u32::MAX };
        for item in &shop.items {
            let (id, category) = match item {
                ShopItemView::Unit { id, category, .. } | ShopItemView::Upgrade { id, category, .. } => (id, category),
            };
            let credits = spent.get(id).copied().unwrap_or(0);
            allowance.total += credits;
            if category == UPGRADES {
                allowance.upgrades += credits;
            }
            if let ShopItemView::Unit { owned, unlock_mode: false, pack_size, .. } = item
                && category == REINFORCEMENTS
            {
                allowance.stock = allowance.stock.saturating_add(*owned);
                allowance.reserve = allowance.reserve.min(*pack_size);
            }
        }
        if allowance.reserve == u32::MAX {
            allowance.reserve = 0;
        }
        allowance
    }

    /// An allowance that never holds upgrades back, its troop reserve full.
    #[cfg(test)]
    pub(crate) fn unlimited() -> Self {
        Allowance { upgrades: 0, total: 0, stock: TEST_PACK * RESERVE_PACKS, reserve: TEST_PACK }
    }

    /// An allowance holding `stock` reinforcement spawns that never holds upgrades back.
    #[cfg(test)]
    pub(crate) fn stocked(stock: u32) -> Self {
        Allowance { upgrades: 0, total: 0, stock, reserve: TEST_PACK }
    }

    /// An allowance with no troops in stock and upgrades never held back by their share.
    #[cfg(test)]
    pub(crate) fn empty_stock() -> Self {
        Allowance { upgrades: 0, total: u64::from(u32::MAX), stock: 0, reserve: TEST_PACK }
    }

    /// Reinforcement spawns in stock, this turn's buys included.
    pub(crate) fn stock(&self) -> u32 {
        self.stock
    }

    /// Reinforcement spawns that cover one battle: one plain pack.
    pub(crate) fn reserve(&self) -> u32 {
        self.reserve
    }

    /// Reinforcement spawns of a full reserve: [`RESERVE_PACKS`] plain packs.
    pub(crate) fn stockpile(&self) -> u32 {
        self.reserve.saturating_mul(RESERVE_PACKS)
    }

    /// An allowance with no troops in stock and upgrades never held back by their share.
    #[cfg(test)]
    pub(crate) fn empty_stock() -> Self {
        Allowance { upgrades: 0, total: u64::from(u32::MAX), stock: 0 }
    }

    /// Reinforcement spawns in stock, this turn's buys included.
    pub(crate) fn stock(&self) -> u32 {
        self.stock
    }

    /// True while the reinforcement stock is short of one battle's worth; the shops buy troops first until it is not.
    pub(crate) fn short(&self) -> bool {
        self.stock < self.reserve
    }

    /// True when a row of `category` at `price` may be bought: anything but an upgrade always, an upgrade while
    /// the troop reserve is covered or it keeps upgrades within their share.
    pub(crate) fn allows(&self, category: &str, price: u64) -> bool {
        category != UPGRADES || self.stock >= self.reserve || credits(self.upgrades + price) <= UPGRADE_SHARE * credits(self.total + price)
    }

    /// Records a buy of a row of `category` at `price` that adds `spawns` to its stock.
    pub(crate) fn bought(&mut self, category: &str, price: u64, spawns: u32) {
        self.total += price;
        if category == UPGRADES {
            self.upgrades += price;
        }
        if category == REINFORCEMENTS {
            self.stock = self.stock.saturating_add(spawns);
        }
    }
}

/// Reinforcement pack size the unit-test allowances assume, the shipped bot pack.
#[cfg(test)]
pub(crate) const TEST_PACK: u32 = 10;

/// Credits as a float for share arithmetic.
#[expect(clippy::cast_precision_loss, reason = "credit amounts are far below 2^52")]
fn credits(amount: u64) -> f64 {
    amount as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An allowance with this much spent and stocked.
    fn allowance(upgrades: u64, total: u64, stock: u32) -> Allowance {
        Allowance { upgrades, total, stock, reserve: TEST_PACK }
    }

    #[test]
    fn the_first_rung_waits_for_three_times_its_price_in_other_buys() {
        assert!(!allowance(0, 0, 0).allows(UPGRADES, 800));
        assert!(!allowance(0, 2_000, 0).allows(UPGRADES, 800));
        assert!(allowance(0, 2_400, 0).allows(UPGRADES, 800));
        assert!(allowance(0, 0, 0).allows(REINFORCEMENTS, 800) && allowance(0, 0, 0).allows("vehicles", 800));
    }

    #[test]
    fn upgrades_stay_within_their_share_of_lifetime_spending() {
        assert!(!allowance(2_500, 10_000, 0).allows(UPGRADES, 800));
        assert!(allowance(2_500, 13_000, 0).allows(UPGRADES, 800));
    }

    #[test]
    fn a_covered_troop_reserve_frees_the_surplus_for_upgrades() {
        let mut reserve = allowance(0, 0, 0);
        assert!(!reserve.allows(UPGRADES, 800));
        reserve.bought(REINFORCEMENTS, 1_000, 10);
        assert!(reserve.allows(UPGRADES, 800));
    }
}
