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
/// Reinforcement spawns in stock that cover one battle: about one bot pack, inside the 4 to 13 kits bots used in live
/// battles and just above the 8 a side loses per modeled battle (user, 2026-12-13).
pub(crate) const RESERVE_SPAWNS: u32 = 10;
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
}

impl Allowance {
    /// The allowance of a side whose shop is `shop` and which has spent `spent` credits on each row so far.
    pub(crate) fn new(shop: &ShopView, spent: &BTreeMap<Slug, u64>) -> Self {
        let mut allowance = Allowance { upgrades: 0, total: 0, stock: 0 };
        for item in &shop.items {
            let (id, category) = match item {
                ShopItemView::Unit { id, category, .. } | ShopItemView::Upgrade { id, category, .. } => (id, category),
            };
            let credits = spent.get(id).copied().unwrap_or(0);
            allowance.total += credits;
            if category == UPGRADES {
                allowance.upgrades += credits;
            }
            if let ShopItemView::Unit { owned, unlock_mode: false, .. } = item
                && category == REINFORCEMENTS
            {
                allowance.stock = allowance.stock.saturating_add(*owned);
            }
        }
        allowance
    }

    /// An allowance that never holds upgrades back, its troop reserve covered.
    #[cfg(test)]
    pub(crate) fn unlimited() -> Self {
        Allowance { upgrades: 0, total: 0, stock: RESERVE_SPAWNS }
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
        self.stock < RESERVE_SPAWNS
    }

    /// True when a row of `category` at `price` may be bought: anything but an upgrade always, an upgrade while
    /// the troop reserve is covered or it keeps upgrades within their share.
    pub(crate) fn allows(&self, category: &str, price: u64) -> bool {
        category != UPGRADES || self.stock >= RESERVE_SPAWNS || credits(self.upgrades + price) <= UPGRADE_SHARE * credits(self.total + price)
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
        Allowance { upgrades, total, stock }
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
        let mut reserve = allowance(0, 0, RESERVE_SPAWNS - 10);
        assert!(!reserve.allows(UPGRADES, 800));
        reserve.bought(REINFORCEMENTS, 1_000, 10);
        assert!(reserve.allows(UPGRADES, 800));
    }
}
