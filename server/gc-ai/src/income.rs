//! A side's expected income per turn, which sets how dear a row it may save for. The AI keeps no memory between
//! turns, so it reads lifetime earnings from the campaign (shop spending plus the treasury, less the starting
//! treasury) and blends them with an expected income from the payouts, worth [`PRIOR_TURNS`] turns: the first turns
//! read the expectation, and each played turn moves the estimate toward what the side really earns.

use gc_domain::CampaignView;

/// Turns of expected income blended into the estimate; it fades as real turns are played.
const PRIOR_TURNS: f64 = 3.0;

/// Expected credits per turn for a side that has earned `earned` credits since the start, `credit_percent` percent of
/// every payout, viewed through `view` (its own payouts on each world and the turn number).
pub(crate) fn per_turn(view: &CampaignView, earned: u64, credit_percent: u64) -> f64 {
    let played = f64::from(view.turn.saturating_sub(1));
    (expected(view, credit_percent) * PRIOR_TURNS + credits(earned)) / (PRIOR_TURNS + played)
}

/// Income of a turn with one battle, as likely won as lost: the mean of the win and loss payouts over the worlds that
/// pay them, scaled by the credit percent.
fn expected(view: &CampaignView, credit_percent: u64) -> f64 {
    let payouts: Vec<f64> =
        view.planets.iter().filter(|planet| planet.attack_win.get() > 0).map(|planet| credits(planet.attack_win.get() + planet.attack_loss.get()) / 2.0).collect();
    if payouts.is_empty() {
        return 0.0;
    }
    payouts.iter().sum::<f64>() / credits(payouts.len() as u64) * credits(credit_percent) / 100.0
}

/// Credits as a float.
#[expect(clippy::cast_precision_loss, reason = "credit amounts are far below 2^52")]
fn credits(amount: u64) -> f64 {
    amount as f64
}

#[cfg(test)]
mod tests {
    use gc_content::Side;

    use super::*;
    use crate::fixture;

    /// A view of the classic galaxy for side A on `turn`.
    fn view_on(turn: u32) -> CampaignView {
        let mut view = fixture::view(&fixture::campaign("classic", "all-planets"), Side::A);
        view.turn = turn;
        view
    }

    #[test]
    fn the_first_turn_reads_the_expected_income_and_real_turns_take_over() {
        let first = per_turn(&view_on(1), 0, 1);
        assert!(first > 0.0, "turn 1 has an expected income");
        assert!((per_turn(&view_on(1), 0, 3) - 3.0 * first).abs() < 1e-6, "the credit factor scales it");
        let rich = per_turn(&view_on(30), 29 * 2_000, 1);
        assert!(rich > 1_700.0 && rich < 2_000.0, "after many turns it is close to what was earned: {rich}");
        assert!(per_turn(&view_on(30), 0, 1) < 0.1 * first, "a side that earns nothing expects little");
    }
}
