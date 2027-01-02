//! Planet bonuses: battle income, shipyards, trade hubs, recruitment centers, and shop discounts, unlocks, and grants.

use serde::{Deserialize, Serialize};

use crate::slug::Slug;
use crate::{PerSide, Side};

/// One bonus row on a capturable planet. Every row works only while its side owns the planet.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "kebab-case", deny_unknown_fields)]
pub enum Bonus {
    /// Adds `percent` of the payout to every ground battle payout the owner earns, anywhere.
    BattleIncome {
        /// Percent of the payout added, 1 to 100.
        percent: u32,
        /// Factions the bonus applies to; `None` means every faction.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        factions: Option<Vec<Slug>>,
    },
    /// Cuts the owner's ship price by `percent`, and is a respawn site for the owner's last ship.
    Shipyard {
        /// Percent off every ship, 1 to 100.
        percent: u32,
        /// Factions the bonus applies to; `None` means every faction.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        factions: Option<Vec<Slug>>,
    },
    /// Pays the owner `units` credit units at the end of every turn (1 unit is one base capture reward).
    TradeHub {
        /// Credit units per turn, above 0.
        units: f64,
        /// Factions the bonus applies to; `None` means every faction.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        factions: Option<Vec<Slug>>,
    },
    /// Makes every pack the owner buys of one count-mode shop unit bigger: by `percent`, or by the older flat `amount`.
    RecruitmentCenter {
        /// Shop unit id.
        #[serde(rename = "itemId")]
        item: Slug,
        /// Percent added to the pack size, 1 to 100; the percents of several centers add up.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        percent: Option<u32>,
        /// Extra spawns per pack, at least 1; what galaxies written before `percent` use.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        amount: Option<u32>,
        /// Factions the bonus applies to; `None` means every faction.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        factions: Option<Vec<Slug>>,
    },
    /// Cuts the owner's live price for one shop item or upgrade.
    ShopDiscount {
        /// Shop catalog or upgrade id.
        #[serde(rename = "itemId")]
        item: Slug,
        /// Percent off, 1 to 100.
        percent: u32,
        /// Factions the bonus applies to; `None` means every faction.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        factions: Option<Vec<Slug>>,
    },
    /// Locks one shop row until the side owns a planet listing it.
    Unlock {
        /// Shop catalog or upgrade id.
        #[serde(rename = "itemId")]
        item: Slug,
        /// In an unlock-mode category, holding the planet also unlocks the unit for good, free; count mode ignores it.
        #[serde(default, skip_serializing_if = "is_false")]
        free: bool,
        /// Factions the bonus applies to; `None` means every faction.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        factions: Option<Vec<Slug>>,
    },
    /// While owned, adds free stock of one shop row: `packs` purchases' worth, or the older `qty` exact count.
    Grant {
        /// Shop catalog or upgrade id.
        #[serde(rename = "itemId")]
        item: Slug,
        /// Packs granted, at least 1; a pack is what one purchase adds (one copy or rung where there are no packs).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        packs: Option<u32>,
        /// Exact copies or rungs granted by galaxies written before packs; a row with neither grants 1.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        qty: Option<u32>,
        /// Factions the bonus applies to; `None` means every faction.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        factions: Option<Vec<Slug>>,
    },
}

/// What a side's grant rows for one shop row add up to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Granted {
    /// Exact copies or rungs.
    pub copies: u32,
    /// Packs, each as large as one purchase.
    pub packs: u32,
}

impl Granted {
    /// The copies or rungs these come to when one pack holds `pack`.
    #[must_use]
    pub fn total(self, pack: u32) -> u32 {
        self.copies.saturating_add(self.packs.saturating_mul(pack))
    }

    /// The amount one grant row adds; a row with neither field is one exact copy.
    #[must_use]
    pub fn of_row(packs: Option<u32>, qty: Option<u32>) -> Self {
        match packs {
            Some(packs) => Self { copies: qty.unwrap_or(0), packs },
            None => Self { copies: qty.unwrap_or(1), packs: 0 },
        }
    }
}

/// True for `false`; keeps the default free-unlock flag out of written files.
#[expect(clippy::trivially_copy_pass_by_ref, reason = "serde skip_serializing_if passes a reference")]
const fn is_false(flag: &bool) -> bool {
    !*flag
}

impl Bonus {
    /// The faction scope list, if the bonus is scoped.
    #[must_use]
    pub fn factions(&self) -> Option<&[Slug]> {
        match self {
            Bonus::BattleIncome { factions, .. }
            | Bonus::Shipyard { factions, .. }
            | Bonus::TradeHub { factions, .. }
            | Bonus::RecruitmentCenter { factions, .. }
            | Bonus::ShopDiscount { factions, .. }
            | Bonus::Unlock { factions, .. }
            | Bonus::Grant { factions, .. } => factions.as_deref(),
        }
    }

    /// Checks the row's own value ranges.
    ///
    /// # Errors
    /// Returns a message for an empty faction list, a percent outside 1..=100 (0..=100 for a shipyard),
    /// a non-positive trade amount, a zero grant or recruitment amount, a grant with both `packs` and `qty`, or a recruitment
    /// center without exactly one of `percent` and `amount`.
    pub fn check(&self) -> Result<(), String> {
        if self.factions().is_some_and(<[Slug]>::is_empty) {
            return Err("Bonus factions must list at least one faction".to_owned());
        }
        let percent_ok = |percent: &u32| (1..=100).contains(percent);
        match self {
            Bonus::BattleIncome { percent, .. } if !percent_ok(percent) => {
                Err("Battle income percent must be between 1 and 100".to_owned())
            }
            Bonus::Shipyard { percent, .. } if *percent > 100 => {
                Err("Shipyard percent must be between 0 and 100".to_owned())
            }
            Bonus::ShopDiscount { percent, .. } if !percent_ok(percent) => {
                Err("Shop discount percent must be between 1 and 100".to_owned())
            }
            Bonus::TradeHub { units, .. } if !(units.is_finite() && *units > 0.0) => {
                Err("Trade hub units must be above 0".to_owned())
            }
            Bonus::RecruitmentCenter { percent: Some(_), amount: Some(_), .. } | Bonus::RecruitmentCenter { percent: None, amount: None, .. } => {
                Err("A recruitment center takes percent or amount".to_owned())
            }
            Bonus::RecruitmentCenter { percent: Some(percent), .. } if !percent_ok(percent) => {
                Err("Recruitment center percent must be between 1 and 100".to_owned())
            }
            Bonus::RecruitmentCenter { amount: Some(0), .. } => Err("Recruitment center amount must be at least 1".to_owned()),
            Bonus::Grant { packs: Some(_), qty: Some(_), .. } => Err("A grant takes packs or qty, not both".to_owned()),
            Bonus::Grant { packs: Some(0), .. } | Bonus::Grant { qty: Some(0), .. } => Err("Grant amount must be at least 1".to_owned()),
            _ => Ok(()),
        }
    }

    /// True when unscoped, or scoped to `faction`.
    #[must_use]
    pub fn applies_to(&self, faction: &str) -> bool {
        self.factions().is_none_or(|list| list.is_empty() || list.iter().any(|slug| slug.as_str() == faction))
    }

    /// True when unscoped, or scoped to at least one of the playing factions.
    #[must_use]
    pub fn in_match(&self, playing: &PerSide<Slug>) -> bool {
        Side::BOTH.iter().any(|side| self.applies_to(playing[*side].as_str()))
    }
}

/// Bonus rows that apply to `faction`.
fn for_faction<'a>(rows: &'a [Bonus], faction: &'a str) -> impl Iterator<Item = &'a Bonus> {
    rows.iter().filter(move |row| row.applies_to(faction))
}

/// Combined battle income percent of the rows.
#[must_use]
pub fn battle_income_percent(rows: &[Bonus], faction: &str) -> u32 {
    for_faction(rows, faction)
        .filter_map(|row| match row {
            Bonus::BattleIncome { percent, .. } => Some(*percent),
            _ => None,
        })
        .fold(0, u32::saturating_add)
}

/// Combined percent off ships from shipyard rows, capped at 100.
#[must_use]
pub fn ship_percent_off(rows: &[Bonus], faction: &str) -> u32 {
    let total: u32 = for_faction(rows, faction)
        .filter_map(|row| match row {
            Bonus::Shipyard { percent, .. } => Some(*percent),
            _ => None,
        })
        .fold(0, u32::saturating_add);
    total.min(100)
}

/// True when the rows include a shipyard.
#[must_use]
pub fn has_shipyard(rows: &[Bonus], faction: &str) -> bool {
    for_faction(rows, faction).any(|row| matches!(row, Bonus::Shipyard { .. }))
}

/// Combined credit units per turn from trade hub rows.
#[must_use]
pub fn trade_units(rows: &[Bonus], faction: &str) -> f64 {
    for_faction(rows, faction)
        .map(|row| match row {
            Bonus::TradeHub { units, .. } => units.max(0.0),
            _ => 0.0,
        })
        .sum()
}

/// Spawns in a pack of `item` that holds `base` without recruitment centers. Their percents add up and multiply `base`,
/// rounded up so a center always adds something; flat amounts come on top.
#[must_use]
pub fn recruited_pack(rows: &[Bonus], item: &str, faction: &str, base: u32) -> u32 {
    let (percent, amount) = for_faction(rows, faction).fold((0_u32, 0_u32), |(percents, amounts), row| match row {
        Bonus::RecruitmentCenter { item: id, percent, amount, .. } if id.as_str() == item => {
            (percents.saturating_add(percent.unwrap_or(0)), amounts.saturating_add(amount.unwrap_or(0)))
        }
        _ => (percents, amounts),
    });
    let multiplied = (u64::from(base) * (100 + u64::from(percent))).div_ceil(100);
    u32::try_from(multiplied).unwrap_or(u32::MAX).saturating_add(amount)
}

/// Combined percent off one shop item, capped at 100.
#[must_use]
pub fn percent_off(rows: &[Bonus], item: &str, faction: &str) -> u32 {
    let total: u32 = for_faction(rows, faction)
        .filter_map(|row| match row {
            Bonus::ShopDiscount { item: id, percent, .. } if id.as_str() == item => Some(*percent),
            _ => None,
        })
        .fold(0, u32::saturating_add);
    total.min(100)
}

/// True when the rows include an unlock gate for `item`.
#[must_use]
pub fn has_unlock(rows: &[Bonus], item: &str, faction: &str) -> bool {
    for_faction(rows, faction).any(|row| matches!(row, Bonus::Unlock { item: id, .. } if id.as_str() == item))
}

/// What the rows grant of `item`, exact copies and packs apart.
#[must_use]
pub fn granted_of(rows: &[Bonus], item: &str, faction: &str) -> Granted {
    for_faction(rows, faction)
        .filter_map(|row| match row {
            Bonus::Grant { item: id, packs, qty, .. } if id.as_str() == item => Some(Granted::of_row(*packs, *qty)),
            _ => None,
        })
        .fold(Granted::default(), |sum, row| Granted {
            copies: sum.copies.saturating_add(row.copies),
            packs: sum.packs.saturating_add(row.packs),
        })
}

/// Applies a percent off a price; a positive price stays at least 1 and a zero price stays 0.
#[must_use]
pub fn price_after(base: u64, percent: u32) -> u64 {
    if base == 0 || percent == 0 {
        return base;
    }
    let cut = u64::from(percent.min(100));
    (base * (100 - cut) / 100).max(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn slug(text: &str) -> Slug {
        Slug::parse(text).unwrap()
    }

    fn discount(item: &str, percent: u32, factions: Option<Vec<Slug>>) -> Bonus {
        Bonus::ShopDiscount { item: slug(item), percent, factions }
    }

    #[test]
    fn an_unlock_row_reads_the_free_flag_and_writes_it_only_when_set() {
        let free: Bonus = serde_json::from_str(r#"{"type":"unlock","itemId":"luke","free":true}"#).unwrap();
        assert_eq!(free, Bonus::Unlock { item: slug("luke"), free: true, factions: None });
        let plain: Bonus = serde_json::from_str(r#"{"type":"unlock","itemId":"luke"}"#).unwrap();
        assert_eq!(serde_json::to_string(&plain).unwrap(), r#"{"type":"unlock","itemId":"luke"}"#);
    }

    #[test]
    fn parses_kebab_case_types_and_item_id() {
        let bonus: Bonus = serde_json::from_str(r#"{"type":"shop-discount","itemId":"vader","percent":20}"#).unwrap();
        assert_eq!(bonus, discount("vader", 20, None));
        let hub: Bonus = serde_json::from_str(r#"{"type":"trade-hub","units":0.5}"#).unwrap();
        assert_eq!(hub, Bonus::TradeHub { units: 0.5, factions: None });
        let center: Bonus = serde_json::from_str(r#"{"type":"recruitment-center","itemId":"atst","amount":2}"#).unwrap();
        assert_eq!(center, Bonus::RecruitmentCenter { item: slug("atst"), percent: None, amount: Some(2), factions: None });
    }

    #[test]
    fn rejects_unknown_keys_and_retired_types() {
        assert!(serde_json::from_str::<Bonus>(r#"{"type":"battle-income","percent":10,"extra":1}"#).is_err());
        assert!(serde_json::from_str::<Bonus>(r#"{"type":"prosperous"}"#).is_err());
        assert!(serde_json::from_str::<Bonus>(r#"{"type":"weapons-contractor"}"#).is_err());
    }

    #[test]
    fn check_refuses_out_of_range_values() {
        assert!(Bonus::BattleIncome { percent: 0, factions: None }.check().is_err());
        assert!(Bonus::Shipyard { percent: 101, factions: None }.check().is_err());
        assert!(Bonus::Shipyard { percent: 0, factions: None }.check().is_ok(), "a shipyard with no discount");
        assert!(Bonus::TradeHub { units: 0.0, factions: None }.check().is_err());
        assert!(Bonus::TradeHub { units: f64::NAN, factions: None }.check().is_err());
        let center = |percent, amount| Bonus::RecruitmentCenter { item: slug("atst"), percent, amount, factions: None };
        assert!(center(None, Some(0)).check().is_err());
        assert!(center(Some(0), None).check().is_err());
        assert!(center(Some(101), None).check().is_err());
        assert!(center(Some(25), Some(2)).check().is_err());
        assert!(center(None, None).check().is_err());
        assert!(center(Some(25), None).check().is_ok());
        assert!(Bonus::TradeHub { units: 0.25, factions: None }.check().is_ok());
    }

    fn grant(item: &str, packs: Option<u32>, qty: Option<u32>) -> Bonus {
        Bonus::Grant { item: slug(item), packs, qty, factions: None }
    }

    #[test]
    fn a_grant_written_before_packs_keeps_its_exact_count() {
        let old: Bonus = serde_json::from_str(r#"{"type":"grant","itemId":"atst","qty":20}"#).unwrap();
        assert_eq!(old, grant("atst", None, Some(20)));
        assert!(old.check().is_ok());
        assert_eq!(granted_of(&[old.clone()], "atst", "x").total(10), 20, "the pack size never scales an exact count");
        assert_eq!(serde_json::to_string(&old).unwrap(), r#"{"type":"grant","itemId":"atst","qty":20}"#);
        let bare: Bonus = serde_json::from_str(r#"{"type":"grant","itemId":"atst"}"#).unwrap();
        assert_eq!(granted_of(&[bare.clone()], "atst", "x").total(10), 1, "a row with neither field still grants one");
        assert_eq!(serde_json::to_string(&bare).unwrap(), r#"{"type":"grant","itemId":"atst"}"#);
    }

    #[test]
    fn a_pack_grant_scales_with_the_pack() {
        let row: Bonus = serde_json::from_str(r#"{"type":"grant","itemId":"atst","packs":2}"#).unwrap();
        assert_eq!(row, grant("atst", Some(2), None));
        assert!(row.check().is_ok());
        assert_eq!(serde_json::to_string(&row).unwrap(), r#"{"type":"grant","itemId":"atst","packs":2}"#);
        let granted = granted_of(&[row], "atst", "x");
        assert_eq!((granted.total(1), granted.total(8), granted.total(13)), (2, 16, 26));
    }

    #[test]
    fn recruitment_percents_add_up_then_flat_amounts_come_on_top() {
        let center = |percent, amount| Bonus::RecruitmentCenter { item: slug("atst"), percent, amount, factions: None };
        let pack = |rows: &[Bonus], base| recruited_pack(rows, "atst", "rebel-alliance", base);
        let half = [center(Some(25), None), center(Some(25), None)];
        assert_eq!(pack(&half, 8), 12);
        assert_eq!(pack(&half, 5), 8, "7.5 rounds up");
        assert_eq!(pack(&[center(Some(10), None)], 2), 3, "a center always adds something");
        assert_eq!(pack(&[center(Some(25), None), center(None, Some(3))], 8), 13);
        assert_eq!(pack(&[center(None, Some(3))], 8), 11);
        assert_eq!(pack(&[], 8), 8);
        let row: Bonus = serde_json::from_str(r#"{"type":"recruitment-center","itemId":"atst","percent":25}"#).unwrap();
        assert_eq!(row, center(Some(25), None));
        assert_eq!(serde_json::to_string(&row).unwrap(), r#"{"type":"recruitment-center","itemId":"atst","percent":25}"#);
    }

    #[test]
    fn a_grant_needs_one_positive_amount() {
        assert!(grant("atst", Some(1), Some(5)).check().is_err(), "both amounts");
        assert!(grant("atst", Some(0), None).check().is_err());
        assert!(grant("atst", None, Some(0)).check().is_err());
    }

    #[test]
    fn discounts_stack_and_cap_at_one_hundred() {
        let rows = [discount("vader", 60, None), discount("vader", 70, None), discount("boba", 10, None)];
        assert_eq!(percent_off(&rows, "vader", "galactic-empire"), 100);
    }

    #[test]
    fn shipyards_stack_and_cap_at_one_hundred() {
        let rows = [Bonus::Shipyard { percent: 60, factions: None }, Bonus::Shipyard { percent: 50, factions: None }];
        assert_eq!(ship_percent_off(&rows, "x"), 100);
        assert!(has_shipyard(&rows, "x"));
    }

    #[test]
    fn battle_income_trade_and_recruits_sum() {
        let rows = [
            Bonus::BattleIncome { percent: 25, factions: None },
            Bonus::BattleIncome { percent: 15, factions: Some(vec![slug("other")]) },
            Bonus::TradeHub { units: 0.25, factions: None },
            Bonus::TradeHub { units: 0.5, factions: None },
            Bonus::RecruitmentCenter { item: slug("atst"), percent: None, amount: Some(2), factions: None },
            Bonus::RecruitmentCenter { item: slug("atst"), percent: None, amount: Some(1), factions: None },
        ];
        assert_eq!(battle_income_percent(&rows, "x"), 25);
        assert!((trade_units(&rows, "x") - 0.75).abs() < 1e-9);
        assert_eq!(recruited_pack(&rows, "atst", "x", 4), 7);
        assert_eq!(recruited_pack(&rows, "vader", "x", 4), 4);
    }

    #[test]
    fn scoped_bonus_skips_other_factions() {
        let rows = [discount("vader", 50, Some(vec![slug("galactic-empire")]))];
        assert_eq!(percent_off(&rows, "vader", "rebel-alliance"), 0);
        assert_eq!(percent_off(&rows, "vader", "galactic-empire"), 50);
    }

    #[test]
    fn cross_era_hero_grant_applies_to_every_listed_faction() {
        let scope = vec![slug("galactic-republic"), slug("rebel-alliance")];
        let rows = [Bonus::Grant { item: slug("yoda"), packs: None, qty: Some(1), factions: Some(scope) }];
        assert_eq!(granted_of(&rows, "yoda", "galactic-republic").total(1), 1);
        assert_eq!(granted_of(&rows, "yoda", "rebel-alliance").total(1), 1);
        assert_eq!(granted_of(&rows, "yoda", "galactic-empire"), Granted::default());
        let rebels_vs_empire = PerSide::new(slug("rebel-alliance"), slug("galactic-empire"));
        let empire_vs_first_order = PerSide::new(slug("galactic-empire"), slug("first-order"));
        assert!(rows[0].in_match(&rebels_vs_empire));
        assert!(!rows[0].in_match(&empire_vs_first_order));
    }

    #[test]
    fn price_after_keeps_positive_prices_at_least_one() {
        assert_eq!(price_after(10, 99), 1);
        assert_eq!(price_after(0, 50), 0);
        assert_eq!(price_after(1000, 25), 750);
        assert_eq!(price_after(999, 100), 1);
    }

    #[test]
    fn grants_sum_their_copies_and_packs_apart() {
        let rows = [grant("atst", None, Some(2)), grant("atst", None, Some(3)), grant("atst", Some(1), None), grant("atst", Some(2), None)];
        assert_eq!(granted_of(&rows, "atst", "x"), Granted { copies: 5, packs: 3 });
        assert_eq!(granted_of(&rows, "atst", "x").total(10), 35);
    }
}
