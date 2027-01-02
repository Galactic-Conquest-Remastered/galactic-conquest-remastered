//! Worth of planet bonus rows to the side that holds them, in planet units, priced from the side's own shop.
//!
//! Every kind is valued as the credits it is expected to save or earn over a short horizon, turned into
//! planet units the way the rest of the planner counts credits. A row about a shop item the side cannot price
//! (the enemy's shop is hidden, or the id is not in the catalog) falls back to a flat worth.

use gc_domain::{BonusView, ShopItemView, ShopView};

use crate::gain::worth_of_credits;

/// Turns a held world is expected to keep paying a per-turn bonus.
const TURNS_AHEAD: f64 = 4.0;
/// Battles a held world's battle income or refreshed grant is expected to touch.
const BATTLES_AHEAD: f64 = 2.0;
/// Purchases of one item a discount or recruitment center is expected to touch.
const BUYS_AHEAD: f64 = 2.0;
/// Worth of a shipyard as a respawn site nearer the front than the capital.
const RESPAWN_SITE_WORTH: f64 = 0.25;
/// Worth of a shipyard as a place to buy ships; only shipyards sell ships, capitals do not.
const BUILD_SITE_WORTH: f64 = 0.5;
/// Worth of a row about a shop item the side cannot price.
const UNKNOWN_ITEM_WORTH: f64 = 0.5;

/// True for a row that only acts through the shop. With the shop off every unit is simply available in battle, so
/// such a row is worth nothing; credit rows and shipyards still count, since credits still buy ships.
pub(crate) fn needs_shop(bonus: &BonusView) -> bool {
    match bonus {
        BonusView::ShopDiscount { .. } | BonusView::RecruitmentCenter { .. } | BonusView::Grant { .. } | BonusView::Unlock { .. } => true,
        BonusView::BattleIncome { .. } | BonusView::TradeHub { .. } | BonusView::Shipyard { .. } => false,
    }
}

/// What the side holding the rows can see of prices.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Prices<'a> {
    /// The side's own shop; `None` for the enemy, whose shop is hidden.
    pub(crate) shop: Option<&'a ShopView>,
    /// Credits per ship before shipyard discounts.
    pub(crate) ship_cost: u64,
}

impl Prices<'_> {
    /// Worth of one bonus row to its holder.
    #[expect(clippy::cast_precision_loss, reason = "credit amounts are far below 2^52")]
    pub(crate) fn worth(&self, bonus: &BonusView) -> f64 {
        match bonus {
            BonusView::BattleIncome { credits, .. } => self.credits(credits.get() as f64) * BATTLES_AHEAD,
            BonusView::TradeHub { credits, .. } => self.credits(credits.get() as f64) * TURNS_AHEAD,
            BonusView::Shipyard { percent, .. } => {
                self.credits(self.ship_cost as f64 * f64::from(*percent) / 100.0) + RESPAWN_SITE_WORTH + BUILD_SITE_WORTH
            }
            BonusView::ShopDiscount { item_id, percent, .. } => {
                self.item(item_id.as_str(), |item| item.next_price * f64::from(*percent) / 100.0 * BUYS_AHEAD)
            }
            BonusView::RecruitmentCenter { item_id, amount, in_percent, .. } => self.item(item_id.as_str(), |item| {
                // A percent is that share of a purchase for free; a flat amount, that many spawns.
                let each = if *in_percent { item.next_price / 100.0 } else { item.per_spawn.unwrap_or(0.0) };
                item.per_spawn.map_or(0.0, |_| each * f64::from(*amount) * BUYS_AHEAD)
            }),
            BonusView::Grant { item_id, qty, in_packs, .. } => self.item(item_id.as_str(), |item| match item.per_spawn {
                // A granted pack is worth what buying one costs; an exact count, that many spawns.
                Some(each) => (if *in_packs { item.next_price } else { each }) * f64::from(*qty) * BATTLES_AHEAD,
                None => item.next_price * f64::from(*qty),
            }),
            BonusView::Unlock { item_id, .. } => self.item(item_id.as_str(), |item| item.next_price),
        }
    }

    /// Planet units of a credit amount.
    fn credits(&self, credits: f64) -> f64 {
        worth_of_credits(credits, self.ship_cost)
    }

    /// Worth from an item's prices, or the flat fallback when the item cannot be priced.
    fn item(&self, id: &str, credits: impl Fn(ItemPrice) -> f64) -> f64 {
        self.shop.and_then(|shop| price_of(shop, id)).map_or(UNKNOWN_ITEM_WORTH, |price| self.credits(credits(price)))
    }
}

/// The prices one shop row offers.
#[derive(Debug, Clone, Copy)]
struct ItemPrice {
    /// The next purchase: a pack, an unlock, or the next rung (the top rung once finished).
    next_price: f64,
    /// Credits per spawn of a count-mode unit; `None` for unlock-mode units and upgrades.
    per_spawn: Option<f64>,
}

/// Prices of a shop row by id.
#[expect(clippy::cast_precision_loss, reason = "credit amounts are far below 2^52")]
fn price_of(shop: &ShopView, id: &str) -> Option<ItemPrice> {
    shop.items.iter().find_map(|item| match item {
        ShopItemView::Unit { id: row, cost, unlock_mode, pack_size, .. } if row.as_str() == id => {
            let next_price = cost.get() as f64;
            let per_spawn = (!unlock_mode).then(|| next_price / f64::from((*pack_size).max(1)));
            Some(ItemPrice { next_price, per_spawn })
        }
        ShopItemView::Upgrade { id: row, tiers, owned_index, .. } if row.as_str() == id => {
            let next = usize::try_from(*owned_index).ok().map_or(0, |index| index + 1);
            let rung = tiers.get(next).or_else(|| tiers.last())?;
            Some(ItemPrice { next_price: rung.price.get() as f64, per_spawn: None })
        }
        _ => None,
    })
}

#[cfg(test)]
mod tests {
    use gc_content::{Side, Slug};
    use gc_domain::{BonusView, Credits};

    use super::{Prices, UNKNOWN_ITEM_WORTH};
    use crate::fixture::board;

    fn slug(text: &str) -> Slug {
        Slug::parse(text).unwrap()
    }

    #[test]
    fn credit_bonuses_are_worth_their_credits_over_the_horizon() {
        let prices = Prices { shop: None, ship_cost: 1500 };
        let hub = prices.worth(&BonusView::TradeHub { credits: Credits::new(250), factions: None });
        let income = prices.worth(&BonusView::BattleIncome { percent: 25, credits: Credits::new(250), factions: None });
        assert!(hub > income, "a trade hub pays every turn, battle income only on battles");
        assert!((hub - 1.0).abs() < 1e-9, "250 cr for 4 turns is 1000 cr, one planet unit");
    }

    #[test]
    fn a_bigger_shipyard_discount_is_worth_more() {
        let prices = Prices { shop: None, ship_cost: 1500 };
        let small = prices.worth(&BonusView::Shipyard { percent: 10, factions: None });
        let big = prices.worth(&BonusView::Shipyard { percent: 50, factions: None });
        assert!(big > small && small > 0.25);
    }

    #[test]
    fn item_rows_price_from_the_own_shop_and_fall_back_without_it() {
        let (_, _, view) = board("spec-bonus", "all-planets", Side::A);
        let shop = view.shop.as_ref().expect("the commander sees its shop");
        let own = Prices { shop: Some(shop), ship_cost: 1500 };
        let blind = Prices { shop: None, ship_cost: 1500 };
        let cheap = BonusView::ShopDiscount { item_id: slug("rebel-rocket-trooper"), item_name: String::new(), percent: 10, factions: None };
        let dear = BonusView::ShopDiscount { item_id: slug("rebel-rocket-trooper"), item_name: String::new(), percent: 90, factions: None };
        assert!(own.worth(&dear) > own.worth(&cheap));
        assert!((blind.worth(&dear) - UNKNOWN_ITEM_WORTH).abs() < 1e-9);
        let missing = BonusView::Unlock { item_id: slug("no-such-item"), item_name: String::new(), free: false, factions: None };
        assert!((own.worth(&missing) - UNKNOWN_ITEM_WORTH).abs() < 1e-9);
    }

    #[test]
    fn a_pack_grant_is_worth_a_purchase_and_a_count_grant_its_spawns() {
        let (_, _, view) = board("spec-bonus", "all-planets", Side::A);
        let shop = view.shop.as_ref().expect("the commander sees its shop");
        let own = Prices { shop: Some(shop), ship_cost: 1500 };
        let grant = |qty, in_packs| {
            own.worth(&BonusView::Grant { item_id: slug("rebel-rocket-trooper"), item_name: String::new(), qty, in_packs, factions: None })
        };
        assert!(grant(1, true) > grant(1, false), "a pack holds more than one spawn");
        assert!((grant(2, true) - 2.0 * grant(1, true)).abs() < 1e-9, "two packs are worth twice one");
    }

    #[test]
    fn a_percent_recruitment_center_is_worth_more_the_higher_it_is() {
        let (_, _, view) = board("spec-bonus", "all-planets", Side::A);
        let shop = view.shop.as_ref().expect("the commander sees its shop");
        let own = Prices { shop: Some(shop), ship_cost: 1500 };
        let center = |amount, in_percent| {
            own.worth(&BonusView::RecruitmentCenter { item_id: slug("rebel-rocket-trooper"), item_name: String::new(), amount, in_percent, factions: None })
        };
        assert!(center(25, true) > 0.0 && center(3, false) > 0.0);
        assert!((center(50, true) - 2.0 * center(25, true)).abs() < 1e-9);
    }
}
