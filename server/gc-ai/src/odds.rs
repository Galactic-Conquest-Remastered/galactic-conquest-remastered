//! Battle odds from both sides' shops, a hand-set model (not fitted): P(side A wins) = sigmoid(K × (strength A −
//! strength B)). A side's strength sums, over each count-mode unit it holds, the square root of what that stock cost
//! in our shop (spawns × the row's price per spawn), so more of one unit has diminishing returns while different
//! units add up. Each upgrade rung adds a fixed amount set against a gun-tier rung ([`rung_strength`]), and an
//! unlocked unit (unlimited spawns) adds the square root of its unlock price.

use gc_domain::{ShopItemView, ShopView};

use crate::usable::usable;

/// Log-odds of winning per point of strength lead, set so 20 Death Trooper bot spawns (two 1000-credit packs of 10,
/// strength √2000 ≈ 44.7) take an even battle to about 62.5%.
pub const K: f64 = 0.0114;
/// Strength of one gun-tier rung, set so a rung takes an even battle to about 55%.
pub const GUN_TIER_STRENGTH: f64 = 17.6;
/// Upgrade id of the gun-tier ladder.
const GUN_TIER: &str = "gun-tier";
/// Strength of one rung per upgrade ladder, as a share of a gun-tier rung (user, 2026-12-12): an attachment rung
/// 3/8, a star card level 1/2, a star card unlock rung 3/4.
const RUNG_SHARES: [(&str, f64); 4] = [(GUN_TIER, 1.0), ("gun-attachments", 0.375), ("star-level", 0.5), ("star-unlocks", 0.75)];

/// Strength one rung of the upgrade `id` adds; 0 for an upgrade the table does not name.
#[must_use]
pub fn rung_strength(id: &str) -> f64 {
    RUNG_SHARES.iter().find(|(upgrade, _)| *upgrade == id).map_or(0.0, |(_, share)| share * GUN_TIER_STRENGTH)
}

/// Strength of an unlocked unit (unlimited spawns) whose unlock costs `price`: the square root of what it cost, as
/// for stock.
pub(crate) fn unlock_strength(price: u64) -> f64 {
    credits(price).sqrt()
}

/// The chance that the side whose shop is `a` beats the side whose shop is `b`.
#[must_use]
pub fn win_chance(a: &ShopView, b: &ShopView) -> f64 {
    chance(strength(a), strength(b))
}

/// The chance that the side whose shop is `a` beats the side whose shop is `b` in a battle of Kyber mode `mode`,
/// counting only what that mode lets each side use.
#[must_use]
pub fn win_chance_in(a: &ShopView, b: &ShopView, mode: &str) -> f64 {
    chance(strength_in(a, mode), strength_in(b, mode))
}

/// A side's [`strength`] counting only the rows a battle of Kyber mode `mode` lets it use.
#[must_use]
pub fn strength_in(shop: &ShopView, mode: &str) -> f64 {
    shop.items.iter().filter(|item| usable(mode, category(item))).map(row_strength).sum()
}

/// A shop row's category id.
fn category(item: &ShopItemView) -> &str {
    match item {
        ShopItemView::Unit { category, .. } | ShopItemView::Upgrade { category, .. } => category,
    }
}

/// The chance that a side of strength `ours` beats one of strength `theirs`.
#[must_use]
pub fn chance(ours: f64, theirs: f64) -> f64 {
    1.0 / (1.0 + (-K * (ours - theirs)).exp())
}

/// Strength of one count-mode unit row holding `spawns` at `per_spawn` credits each.
pub(crate) fn unit_strength(spawns: f64, per_spawn: f64) -> f64 {
    (spawns * per_spawn).sqrt()
}

/// Credits per spawn of a row priced `price` per pack of `pack`.
pub(crate) fn per_spawn(price: u64, pack: u32) -> f64 {
    credits(price) / f64::from(pack.max(1))
}

/// A price as a float; prices sit far below `u32::MAX`.
fn credits(price: u64) -> f64 {
    u32::try_from(price).map_or(f64::from(u32::MAX), f64::from)
}

/// A side's strength from its shop: √(spawns × price per spawn) per count-mode unit row, its bot quota counted at
/// the bot pack price, plus each upgrade's [`rung_strength`] per rung reached and [`unlock_strength`] per unlocked
/// unit. A comeback bonus counts as held: its spawns as stock and its rung as reached.
#[must_use]
pub fn strength(shop: &ShopView) -> f64 {
    shop.items.iter().map(row_strength).sum()
}

/// One shop row's share of [`strength`].
fn row_strength(item: &ShopItemView) -> f64 {
    match item {
        ShopItemView::Unit { cost, owned, comeback, unlock_mode: false, pack_size, bot_owned, bot_pack_size, .. } => {
            let bots = bot_owned.map_or(0.0, |count| f64::from(count) * per_spawn(cost.get(), bot_pack_size.unwrap_or(*pack_size)));
            unit_strength(1.0, f64::from(owned + comeback) * per_spawn(cost.get(), *pack_size) + bots)
        }
        ShopItemView::Unit { cost, unlock_mode: true, unlimited: true, .. } => unlock_strength(cost.get()),
        ShopItemView::Unit { cost, comeback, pack_size, unlock_mode: true, .. } if *comeback > 0 => {
            unit_strength(1.0, f64::from(*comeback) * per_spawn(cost.get(), *pack_size))
        }
        ShopItemView::Upgrade { id, owned_index, comeback_index, .. } => {
            rung_strength(id.as_str()) * f64::from((*owned_index).max(comeback_index.unwrap_or(0)))
        }
        ShopItemView::Unit { .. } => 0.0,
    }
}

#[cfg(test)]
mod tests {
    use gc_content::Side;
    use gc_domain::{ShopItemView, ShopView};

    use super::{GUN_TIER, GUN_TIER_STRENGTH, rung_strength, strength, win_chance};
    use crate::fixture;

    /// Side `side`'s shop on the classic galaxy with every row at nothing owned.
    fn empty_shop(side: Side) -> ShopView {
        let driver = fixture::campaign("classic", "all-planets");
        let mut shop = fixture::view(&driver, side).shop.expect("a commander sees the shop");
        for item in &mut shop.items {
            match item {
                ShopItemView::Unit { owned, bot_owned, .. } => {
                    *owned = 0;
                    *bot_owned = bot_owned.map(|_| 0);
                }
                ShopItemView::Upgrade { owned_index, .. } => *owned_index = 0,
            }
        }
        shop
    }

    /// Gives the shop's first count-mode reinforcement row `spawns`, priced 1000 credits per 10-spawn pack.
    fn stock(shop: &mut ShopView, spawns: u32) {
        let row = shop.items.iter_mut().find(|item| matches!(item, ShopItemView::Unit { category, unlock_mode: false, .. } if category == "reinforcements"));
        let Some(ShopItemView::Unit { owned, cost, pack_size, bot_owned, .. }) = row else { panic!("no reinforcement row") };
        *owned = spawns;
        *cost = gc_domain::Credits::new(1000);
        *pack_size = 10;
        *bot_owned = None;
    }

    /// Reaches `rungs` on the gun-tier ladder.
    fn gun(shop: &mut ShopView, rungs: u32) {
        for item in &mut shop.items {
            if let ShopItemView::Upgrade { id, owned_index, .. } = item
                && id.as_str() == GUN_TIER
            {
                *owned_index = rungs;
            }
        }
    }

    #[test]
    fn equal_shops_are_even() {
        let (a, b) = (empty_shop(Side::A), empty_shop(Side::B));
        assert!((win_chance(&a, &b) - 0.5).abs() < 1e-9);
    }

    #[test]
    fn twenty_elites_and_a_gun_rung_move_the_odds_as_set() {
        let mut a = empty_shop(Side::A);
        let b = empty_shop(Side::B);
        stock(&mut a, 20);
        assert!((strength(&a) - 2000f64.sqrt()).abs() < 1e-9);
        let elites = win_chance(&a, &b);
        assert!((0.61..0.64).contains(&elites), "20 elites gave {elites}");
        let mut c = empty_shop(Side::A);
        gun(&mut c, 1);
        let rung = win_chance(&c, &b);
        assert!((0.54..0.56).contains(&rung), "a gun rung gave {rung}");
        assert!((win_chance(&b, &a) - (1.0 - elites)).abs() < 1e-9, "odds are symmetric");
    }

    #[test]
    fn upgrade_rungs_are_worth_their_share_of_a_gun_rung() {
        assert!((rung_strength("gun-attachments") - 0.375 * GUN_TIER_STRENGTH).abs() < 1e-9);
        assert!((rung_strength("star-level") - 0.5 * GUN_TIER_STRENGTH).abs() < 1e-9);
        assert!((rung_strength("star-unlocks") - 0.75 * GUN_TIER_STRENGTH).abs() < 1e-9);
        let mut a = empty_shop(Side::A);
        for item in &mut a.items {
            if let ShopItemView::Upgrade { id, owned_index, .. } = item
                && id.as_str() == "star-level"
            {
                *owned_index = 2;
            }
        }
        assert!((strength(&a) - GUN_TIER_STRENGTH).abs() < 1e-9, "two star levels are worth one gun rung");
    }

    #[test]
    fn more_of_one_unit_has_diminishing_returns() {
        let b = empty_shop(Side::B);
        let gains: Vec<f64> = [10, 20, 30]
            .iter()
            .map(|&spawns| {
                let mut a = empty_shop(Side::A);
                stock(&mut a, spawns);
                win_chance(&a, &b)
            })
            .collect();
        assert!(gains[1] - gains[0] < gains[0] - 0.5, "the second pack adds less than the first: {gains:?}");
        assert!(gains[2] - gains[1] < gains[1] - gains[0], "the third adds less again: {gains:?}");
    }

    #[test]
    fn a_comeback_bonus_counts_as_held_strength() {
        let bare = empty_shop(Side::A);
        let mut lifted = bare.clone();
        for item in &mut lifted.items {
            match item {
                ShopItemView::Upgrade { id, tiers, comeback_index, .. } if id.as_str() == "gun-tier" => {
                    *comeback_index = Some(u32::try_from(tiers.len() - 1).unwrap());
                }
                ShopItemView::Unit { category, comeback, .. } if category == "heroes" => *comeback = 1,
                _ => {}
            }
        }
        assert!(strength(&lifted) > strength(&bare) + GUN_TIER_STRENGTH, "{} vs {}", strength(&lifted), strength(&bare));
    }
}
