//! Saving for the win-chance shop ([`crate::win_shop`]): troops first, then at most one target. Each turn a shop first buys reinforcement packs until the side's
//! stock covers one battle (the allowance's reserve), with no saving at all; only then may it save, for one row: the
//! best value per credit among rows costing at most [`REACH_TURNS`] turns of income, when it beats every other row the
//! side can afford. An affordable target is bought first; otherwise the side keeps the target's price and spends the
//! rest. The reach follows income, not the treasury, so savings cannot pull a dearer target into reach and the target
//! stays put until it is bought; at most four turns of income lets a side that covers its battles save for a hero.

use crate::spend::Offer;

/// Turns of income a target may cost at most (user, 2026-12-13: was 2, which kept every hero out of reach).
const REACH_TURNS: f64 = 4.0;

/// How far a side saves.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Saving {
    /// The side's expected income per turn (see `income`).
    income: f64,
}

impl Saving {
    /// A side expecting `income` per turn.
    pub(crate) fn new(income: f64) -> Self {
        Saving { income }
    }

    /// A side with no income to reach any target with.
    #[cfg(test)]
    pub(crate) fn never() -> Self {
        Saving { income: 0.0 }
    }

    /// The most a target may cost; 0 with no income.
    #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "income is a non-negative credit amount far below 2^52")]
    fn reach(self) -> u64 {
        (self.income * REACH_TURNS).max(0.0) as u64
    }
}

/// A turn's shopping: the rows bought and the credits kept for later turns (a target, or the category budgets).
#[derive(Debug, Clone, PartialEq, Default)]
pub(crate) struct Basket {
    /// Rows bought, in order.
    pub(crate) picks: Vec<Offer>,
    /// Credits kept for later turns; ships must not spend them.
    pub(crate) kept: u64,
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
        let saving = Saving::new(250.0);
        let rows = [(0, 400, 1.0), (1, 900, 2.0), (2, 1_500, 5.0)];
        assert_eq!(target(&rows, 400, saving), Some((1, 900)), "1500 is past four turns of 250");
        assert_eq!(target(&rows, 400, Saving::never()), None);
    }

    #[test]
    fn an_affordable_best_row_is_the_target_and_a_tie_is_none() {
        let saving = Saving::new(500.0);
        assert_eq!(target(&[(0, 400, 3.0), (1, 900, 2.0)], 400, saving), Some((0, 400)));
        assert_eq!(target(&[(0, 400, 3.0), (1, 450, 3.0)], 500, saving), None);
    }
}
