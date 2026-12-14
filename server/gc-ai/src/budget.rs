//! Per-category budgets: each shop category owns a share of everything the side has had to spend (its lifetime shop
//! spending plus its treasury), less what it has already spent, and may buy only from that balance. Money a category
//! does not spend stays with it, so a category saves for its dear rows (a hero) on its own and no single target holds
//! the rest back. While the troop stock is short of a battle the troops take a bigger share and the others a smaller
//! one, never none (user, 2026-12-13). No category holds more than its dearest row costs: what lies past that goes to
//! the categories still under theirs, and once every category is full the rest is free for any category. So a side
//! drained of troops rebuilds from about one pack a turn plus that free money, and no category sits on credits it
//! cannot spend. A category with nothing left to buy (every rung owned) or whose stock already covers a battle gives
//! its share to the rest.

use std::collections::BTreeMap;

use gc_content::Slug;
use gc_domain::{ShopItemView, ShopView};

/// Reinforcements category id.
const REINFORCEMENTS: &str = "reinforcements";
/// Share of the side's money each category owns while its troops cover a battle (user, 2026-12-13: troops 50, the other
/// 50 split 20 : 15 : 15).
const SHARES: [(&str, f64); 4] = [(REINFORCEMENTS, 0.65), ("upgrades", 0.14), ("vehicles", 0.105), ("heroes", 0.105)];
/// The troops' share while their stock is short of a battle; the other categories split the rest in their usual
/// proportions.
const SHORT_TROOP_SHARE: f64 = 0.825;

/// What each shop category may still spend this turn.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Budgets {
    /// Credits each budgeted category may spend; a category not named is not budgeted.
    balances: BTreeMap<String, u64>,
    /// Credits past every category's dearest row, which any category may spend.
    free: u64,
}

impl Budgets {
    /// The budgets of a side whose shop is `shop`, which has spent `spent` on each row and holds `treasury`, its troops
    /// short of a battle when `short`. Only the categories that still want money (`live`) share it, each holding at
    /// most its `dearest` row's price.
    pub(crate) fn new(shop: &ShopView, spent: &BTreeMap<Slug, u64>, treasury: u64, short: bool, live: &[&str], dearest: &BTreeMap<&str, u64>) -> Self {
        let mut spent_by: BTreeMap<&str, u64> = BTreeMap::new();
        for item in &shop.items {
            let (id, category) = match item {
                ShopItemView::Unit { id, category, .. } | ShopItemView::Upgrade { id, category, .. } => (id, category),
            };
            *spent_by.entry(category.as_str()).or_default() += spent.get(id).copied().unwrap_or(0);
        }
        let pool = credits(spent_by.values().sum::<u64>() + treasury);
        let shares = shares(short, live);
        let cap = |category: &str| credits(dearest.get(category).copied().unwrap_or(0));
        let mut raw: BTreeMap<&str, f64> =
            shares.iter().map(|(category, share)| (*category, (share * pool - credits(spent_by.get(category).copied().unwrap_or(0))).max(0.0))).collect();
        let mut free = 0.0;
        for _ in 0..shares.len() {
            let spill: f64 = raw.iter_mut().map(|(category, balance)| { let over = (*balance - cap(category)).max(0.0); *balance -= over; over }).sum();
            let room: Vec<(&str, f64)> = shares.iter().filter(|(category, _)| raw[category] < cap(category)).copied().collect();
            let room_share: f64 = room.iter().map(|(_, share)| share).sum();
            if spill <= 0.0 {
                break;
            }
            if room_share <= 0.0 {
                free += spill;
                break;
            }
            for (category, share) in room {
                *raw.get_mut(category).expect("every shared category has a balance") += spill * share / room_share;
            }
        }
        free += raw.iter().map(|(category, balance)| (*balance - cap(category)).max(0.0)).sum::<f64>();
        let owed: f64 = raw.iter().map(|(category, balance)| balance.min(cap(category))).sum::<f64>() + free;
        let scale = if owed > credits(treasury) { credits(treasury) / owed } else { 1.0 };
        #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "a non-negative credit amount far below 2^52")]
        let whole = |amount: f64| (amount * scale) as u64;
        let balances = raw.iter().map(|(category, balance)| ((*category).to_owned(), whole(balance.min(cap(category))))).collect();
        Budgets { balances, free: whole(free) }
    }

    /// True when a row of `category` at `price` fits its category's balance plus the free credits; an unbudgeted
    /// category always fits.
    pub(crate) fn allows(&self, category: &str, price: u64) -> bool {
        self.balances.get(category).is_none_or(|balance| price <= balance + self.free)
    }

    /// Records a buy of a row of `category` at `price`, from its balance first and then the free credits.
    pub(crate) fn spend(&mut self, category: &str, price: u64) {
        if let Some(balance) = self.balances.get_mut(category) {
            let own = price.min(*balance);
            *balance -= own;
            self.free = self.free.saturating_sub(price - own);
        }
    }

    /// Credits the categories other than troops keep for later turns: a ship may spend only the troops' leftover and
    /// unbudgeted money.
    pub(crate) fn kept(&self) -> u64 {
        self.balances.iter().filter(|(category, _)| *category != REINFORCEMENTS).map(|(_, balance)| balance).sum()
    }
}

/// Each live budgeted category's share, scaled up so the live shares sum to 1.
fn shares<'a>(short: bool, live: &[&str]) -> Vec<(&'a str, f64)> {
    let troops = SHARES[0].1;
    let others_scale = if short { (1.0 - SHORT_TROOP_SHARE) / (1.0 - troops) } else { 1.0 };
    let shares: Vec<(&str, f64)> = SHARES
        .iter()
        .filter(|(category, _)| live.contains(category))
        .map(|(category, share)| (*category, if *category == REINFORCEMENTS { if short { SHORT_TROOP_SHARE } else { *share } } else { share * others_scale }))
        .collect();
    let total: f64 = shares.iter().map(|(_, share)| share).sum();
    shares.into_iter().map(|(category, share)| (category, if total > 0.0 { share / total } else { 0.0 })).collect()
}

/// Credits as a float for share arithmetic.
#[expect(clippy::cast_precision_loss, reason = "credit amounts are far below 2^52")]
fn credits(amount: u64) -> f64 {
    amount as f64
}

#[cfg(test)]
mod tests {
    use super::*;

    /// All four categories have something to buy.
    const ALL: [&str; 4] = [REINFORCEMENTS, "upgrades", "vehicles", "heroes"];

    /// Budgets from balances already split, for `allows` and `kept`.
    fn split(pairs: &[(&str, u64)]) -> Budgets {
        Budgets { balances: pairs.iter().map(|(category, balance)| ((*category).to_owned(), *balance)).collect(), free: 0 }
    }

    #[test]
    fn covered_troops_leave_each_category_its_share() {
        let shares = shares(false, &ALL);
        assert!(shares.iter().zip(SHARES).all(|((a, x), (b, y))| a == &b && (x - y).abs() < 1e-9), "{shares:?}");
    }

    #[test]
    fn short_troops_take_more_but_never_all() {
        let shares = shares(true, &ALL);
        assert!((shares[0].1 - SHORT_TROOP_SHARE).abs() < 1e-9);
        assert!(shares[1..].iter().all(|(_, share)| *share > 0.0), "{shares:?}");
        assert!((shares.iter().map(|(_, share)| share).sum::<f64>() - 1.0).abs() < 1e-9);
    }

    #[test]
    fn a_category_with_nothing_to_buy_gives_its_share_away() {
        let shares = shares(false, &[REINFORCEMENTS, "vehicles", "heroes"]);
        assert!(shares.iter().all(|(category, _)| *category != "upgrades"));
        assert!((shares[0].1 - SHARES[0].1 / (1.0 - SHARES[1].1)).abs() < 1e-9);
    }

    #[test]
    fn no_category_holds_more_than_its_dearest_row_and_the_rest_is_free() {
        let spent = BTreeMap::new();
        let shop = ShopView { items: Vec::new(), ..crate::fixture::view(&crate::fixture::campaign("classic", "all-planets"), gc_content::Side::A).shop.expect("a commander sees the shop") };
        let dearest = BTreeMap::from([(REINFORCEMENTS, 1_000), ("upgrades", 800), ("vehicles", 1_500), ("heroes", 2_500)]);
        let budgets = Budgets::new(&shop, &spent, 20_000, false, &ALL, &dearest);
        assert_eq!(budgets.balances[REINFORCEMENTS], 1_000);
        assert_eq!(budgets.balances["heroes"], 2_500);
        assert_eq!(budgets.free, 20_000 - 1_000 - 800 - 1_500 - 2_500);
        let small = Budgets::new(&shop, &spent, 2_000, false, &ALL, &dearest);
        assert_eq!(small.free, 0);
        assert!(small.balances["heroes"] < 2_500 && small.balances[REINFORCEMENTS] == 1_000, "{small:?}");
    }

    #[test]
    fn a_row_must_fit_its_own_category_and_ships_get_only_the_troops_leftover() {
        let mut budgets = split(&[(REINFORCEMENTS, 600), ("heroes", 2_000), ("upgrades", 300)]);
        assert!(budgets.allows(REINFORCEMENTS, 600) && !budgets.allows(REINFORCEMENTS, 700));
        assert!(!budgets.allows("heroes", 2_500) && budgets.allows("other", 9_999));
        budgets.spend("heroes", 500);
        assert_eq!(budgets.kept(), 1_800);
    }
}
