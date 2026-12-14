//! Saving: troops first, then at most one target. Each turn a shop first buys reinforcement packs until the side's
//! stock covers one battle (the allowance's reserve), with no saving at all; only then may it save, for one row: the
//! best value per credit among rows costing at most [`REACH_TURNS`] turns of income, when it beats every other row the
//! side can afford. An affordable target is bought first; otherwise the side keeps the target's price and spends the
//! rest. The reach follows income, not the treasury, so savings cannot pull a dearer target into reach and the target
//! stays put until it is bought; at most four turns of income lets a side that covers its battles save for a hero.
//!
//! An optional [`Fund`] saves for a hero on top: a share of everything the side earns goes into it, less what heroes
//! already cost, and the side keeps that balance (never more than the hero's price) until it covers the hero.

use crate::spend::Offer;

/// Turns of income a target may cost at most (user, 2026-12-13: was 2, which kept every hero out of reach).
const REACH_TURNS: f64 = 4.0;

/// A hero fund: a share of the side's earnings kept toward a hero, which the two-turn saving never reaches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fund {
    /// Percent of everything the side earns that goes into the fund.
    pub share_percent: u32,
    /// Turns of income the hero may cost at most.
    pub reach_turns: u32,
}

impl Fund {
    /// The fund's balance: its share of `earned` less `spent_on_heroes`.
    pub(crate) fn balance(self, earned: u64, spent_on_heroes: u64) -> u64 {
        (earned / 100 * u64::from(self.share_percent.min(100))).saturating_sub(spent_on_heroes)
    }
}

/// Whether and how far a side saves.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Saving {
    /// The side's expected income per turn (see `income`).
    income: f64,
    /// False for a side that never saves and spends everything.
    saves: bool,
    /// The hero fund and its balance, for a side that saves.
    fund: Option<(Fund, u64)>,
    /// Turns of income a target may cost at most; infinite for no bound.
    reach_turns: f64,
}

impl Saving {
    /// A side expecting `income` per turn that saves for targets when `saves`.
    pub(crate) fn new(income: f64, saves: bool) -> Self {
        Saving { income, saves, fund: None, reach_turns: REACH_TURNS }
    }

    /// The same side saving for targets up to `reach_turns` turns of income (infinite for no bound), when set.
    pub(crate) fn reaching(self, reach_turns: Option<f64>) -> Self {
        Saving { reach_turns: reach_turns.unwrap_or(REACH_TURNS), ..self }
    }

    /// The same side also keeping `fund`, holding `balance`, when it saves.
    pub(crate) fn with_fund(self, fund: Option<Fund>, balance: u64) -> Self {
        Saving { fund: fund.map(|fund| (fund, balance)), ..self }
    }

    /// A side that never saves.
    #[cfg(test)]
    pub(crate) fn never() -> Self {
        Saving { income: 0.0, saves: false, fund: None, reach_turns: REACH_TURNS }
    }

    /// The credits the fund keeps out of `budget` toward a hero costing `price`: its balance, at most the price.
    pub(crate) fn fund_kept(self, budget: u64, price: u64) -> u64 {
        self.fund.filter(|_| self.saves).map_or(0, |(_, balance)| balance.min(price).min(budget))
    }

/// The most a target may cost; 0 when the side never saves.
    #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "income is a non-negative credit amount far below 2^52")]
    fn reach(self) -> u64 {
        if !self.saves {
            0
        } else if self.reach_turns.is_infinite() {
            u64::MAX
        } else {
            (self.income * self.reach_turns).max(0.0) as u64
        }
    }
}

/// A turn's shopping: the rows bought and the credits kept for a target.
#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct Basket {
    /// Rows bought, in order.
    pub(crate) picks: Vec<Offer>,
    /// Credits kept toward the target; ships must not spend them.
    pub(crate) kept: u64,
}

/// The fund's hero among `rows` (index, price, value per credit, hero; only rows the side may buy): the best-valued
/// hero within the fund's reach. `None` without a fund or such a hero.
#[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "income is a non-negative credit amount far below 2^52")]
pub(crate) fn fund_target(rows: &[(usize, u64, f64, bool)], saving: Saving) -> Option<(usize, u64)> {
    let (fund, _) = saving.fund.filter(|_| saving.saves)?;
    let reach = (saving.income * f64::from(fund.reach_turns)).max(0.0) as u64;
    rows.iter()
        .filter(|(_, price, value, hero)| *hero && *price <= reach && *value > 0.0)
        .max_by(|a, b| a.2.total_cmp(&b.2))
        .map(|(index, price, _, _)| (*index, *price))
}

/// The target among `rows` (index, price, value per credit; only rows the side may buy) when `left` credits remain:
/// the best-valued row within `saving`'s reach, when it beats every other affordable row. `None` when the side does
/// not save or nothing qualifies.
pub(crate) fn target(rows: &[(usize, u64, f64)], left: u64, saving: Saving) -> Option<(usize, u64)> {
    let reach = saving.reach();
    let &(index, price, value) = rows.iter().filter(|(_, price, _)| *price <= reach).max_by(|a, b| a.2.total_cmp(&b.2))?;
    let others = rows.iter().filter(|(other, price, _)| *other != index && *price <= left).map(|(_, _, value)| *value).fold(0.0, f64::max);
    (value > 0.0 && value > others).then_some((index, price))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_target_is_the_best_row_within_four_turns_of_income() {
        let saving = Saving::new(250.0, true);
        let rows = [(0, 400, 1.0), (1, 900, 2.0), (2, 1_500, 5.0)];
        assert_eq!(target(&rows, 400, saving), Some((1, 900)), "1500 is past four turns of 250");
        assert_eq!(target(&rows, 400, saving.reaching(Some(f64::INFINITY))), Some((2, 1_500)), "no bound reaches it");
        assert_eq!(target(&rows, 400, Saving::never()), None);
    }

    /// A fund keeping 20% of earnings for heroes up to ten turns of income.
    const FUND: Fund = Fund { share_percent: 20, reach_turns: 10 };

    #[test]
    fn the_fund_target_is_the_best_hero_within_the_fund_reach() {
        let saving = Saving::new(500.0, true).with_fund(Some(FUND), 0);
        let rows = [(0, 900, 9.0, false), (1, 2_000, 1.0, true), (2, 3_000, 2.0, true), (3, 6_000, 5.0, true)];
        assert_eq!(fund_target(&rows, saving), Some((2, 3_000)), "6000 is past ten turns of 500; 900 is no hero");
        assert_eq!(fund_target(&rows, Saving::new(500.0, false).with_fund(Some(FUND), 0)), None, "a spender has no fund");
        assert_eq!(fund_target(&rows, Saving::new(500.0, true)), None);
    }

    #[test]
    fn the_fund_holds_its_share_of_earnings_less_heroes_and_keeps_at_most_the_price() {
        assert_eq!(FUND.balance(10_000, 0), 2_000);
        assert_eq!(FUND.balance(10_000, 2_500), 0, "a hero bought spends the fund");
        let saving = Saving::new(500.0, true).with_fund(Some(FUND), 2_000);
        assert_eq!(saving.fund_kept(5_000, 3_000), 2_000);
        assert_eq!(saving.fund_kept(5_000, 1_500), 1_500, "never more than the price");
        assert_eq!(saving.fund_kept(800, 3_000), 800, "never more than the treasury");
        assert_eq!(Saving::new(500.0, false).with_fund(Some(FUND), 2_000).fund_kept(5_000, 3_000), 0);
    }

    #[test]
    fn an_affordable_best_row_is_the_target_and_a_tie_is_none() {
        let saving = Saving::new(500.0, true);
        assert_eq!(target(&[(0, 400, 3.0), (1, 900, 2.0)], 400, saving), Some((0, 400)));
        assert_eq!(target(&[(0, 400, 3.0), (1, 450, 3.0)], 500, saving), None);
    }
}
