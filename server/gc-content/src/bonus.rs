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
    /// Adds `amount` spawns to every pack the owner buys of one count-mode shop unit.
    RecruitmentCenter {
        /// Shop unit id.
        #[serde(rename = "itemId")]
        item: Slug,
        /// Extra spawns per pack, at least 1.
        amount: u32,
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
    /// While owned, adds `qty` copies or upgrade rungs of one shop row for free.
    Grant {
        /// Shop catalog or upgrade id.
        #[serde(rename = "itemId")]
        item: Slug,
        /// Copies or rungs granted, at least 1.
        #[serde(default = "one")]
        qty: u32,
        /// Factions the bonus applies to; `None` means every faction.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        factions: Option<Vec<Slug>>,
    },
}

/// Default grant quantity.
const fn one() -> u32 {
    1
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
    /// a non-positive trade amount, or a zero grant or recruitment amount.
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
            Bonus::RecruitmentCenter { amount: 0, .. } => Err("Recruitment center amount must be at least 1".to_owned()),
            Bonus::Grant { qty: 0, .. } => Err("Grant quantity must be at least 1".to_owned()),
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

/// Extra spawns per pack of `item` from recruitment center rows.
#[must_use]
pub fn recruits_per_pack(rows: &[Bonus], item: &str, faction: &str) -> u32 {
    for_faction(rows, faction)
        .filter_map(|row| match row {
            Bonus::RecruitmentCenter { item: id, amount, .. } if id.as_str() == item => Some(*amount),
            _ => None,
        })
        .fold(0, u32::saturating_add)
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

/// Extra copies or rungs of `item` granted by the rows.
#[must_use]
pub fn granted_qty(rows: &[Bonus], item: &str, faction: &str) -> u32 {
    for_faction(rows, faction)
        .filter_map(|row| match row {
            Bonus::Grant { item: id, qty, .. } if id.as_str() == item => Some(*qty),
            _ => None,
        })
        .fold(0, u32::saturating_add)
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
        assert_eq!(center, Bonus::RecruitmentCenter { item: slug("atst"), amount: 2, factions: None });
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
        assert!(Bonus::RecruitmentCenter { item: slug("atst"), amount: 0, factions: None }.check().is_err());
        assert!(Bonus::TradeHub { units: 0.25, factions: None }.check().is_ok());
    }

    #[test]
    fn grant_quantity_defaults_to_one() {
        let bonus: Bonus = serde_json::from_str(r#"{"type":"grant","itemId":"atst"}"#).unwrap();
        assert!(matches!(bonus, Bonus::Grant { qty: 1, .. }));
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
            Bonus::RecruitmentCenter { item: slug("atst"), amount: 2, factions: None },
            Bonus::RecruitmentCenter { item: slug("atst"), amount: 1, factions: None },
        ];
        assert_eq!(battle_income_percent(&rows, "x"), 25);
        assert!((trade_units(&rows, "x") - 0.75).abs() < 1e-9);
        assert_eq!(recruits_per_pack(&rows, "atst", "x"), 3);
        assert_eq!(recruits_per_pack(&rows, "vader", "x"), 0);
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
        let rows = [Bonus::Grant { item: slug("yoda"), qty: 1, factions: Some(scope) }];
        assert_eq!(granted_qty(&rows, "yoda", "galactic-republic"), 1);
        assert_eq!(granted_qty(&rows, "yoda", "rebel-alliance"), 1);
        assert_eq!(granted_qty(&rows, "yoda", "galactic-empire"), 0);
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
    fn grants_sum_their_quantities() {
        let rows = [
            Bonus::Grant { item: slug("atst"), qty: 2, factions: None },
            Bonus::Grant { item: slug("atst"), qty: 3, factions: None },
        ];
        assert_eq!(granted_qty(&rows, "atst", "x"), 5);
    }
}
