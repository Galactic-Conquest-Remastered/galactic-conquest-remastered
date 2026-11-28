//! Rubber-banding: how far the side is losing its recent battles, read from the battle history.
//!
//! It only sets how much the AI buys in the shop to compensate; moves and attacks never read it, so a strong
//! player meets tougher fights, not fewer.

use gc_content::Side;
use gc_domain::Record;

/// Recent battles the estimate reads; older results drop out so it follows the current balance.
const WINDOW: usize = 10;
/// Even pseudo-battles mixed into the estimate, so two early losses do not read as a rout.
const PRIOR_BATTLES: u32 = 4;

/// From 0 (holding even or winning) to 1 (losing every recent battle).
pub(crate) fn pressure(history: &[Record], side: Side) -> f64 {
    let recent = history.iter().rev().filter(|record| record.fight.involves(side)).take(WINDOW);
    let (fought, lost) = recent.fold((0u32, 0u32), |(fought, lost), record| (fought + 1, lost + u32::from(record.winner != side)));
    let loss_rate = (f64::from(lost) + 0.5 * f64::from(PRIOR_BATTLES)) / f64::from(fought + PRIOR_BATTLES);
    ((loss_rate - 0.5) / 0.5).clamp(0.0, 1.0)
}

#[cfg(test)]
mod tests {
    use gc_content::{PlanetId, Side};
    use gc_domain::{Fight, Record, Report, ShipId, Stage};

    use super::pressure;

    /// A ground battle `a` attacked and `winner` won.
    fn battle(winner: Side) -> Record {
        let fight = Fight {
            planet: PlanetId::new("n1"),
            attacker: Side::A,
            attacker_ship: ShipId::new(1),
            defender: Side::B,
            stage: Stage::Ground,
            map: String::new(),
            mode: String::new(),
        };
        Record::new(fight, winner, &Report::default())
    }

    #[test]
    fn no_battles_means_no_pressure() {
        assert!(pressure(&[], Side::B).abs() < f64::EPSILON);
    }

    #[test]
    fn winning_or_trading_evenly_means_no_pressure() {
        let even: Vec<Record> = [Side::A, Side::B].into_iter().cycle().take(10).map(battle).collect();
        assert!(pressure(&even, Side::B).abs() < f64::EPSILON);
        assert!(pressure(&vec![battle(Side::B); 6], Side::B).abs() < f64::EPSILON);
    }

    #[test]
    fn losing_streaks_build_pressure_and_only_recent_battles_count() {
        let two = pressure(&vec![battle(Side::A); 2], Side::B);
        let ten = pressure(&vec![battle(Side::A); 10], Side::B);
        assert!(0.0 < two && two < ten && ten <= 1.0, "two {two}, ten {ten}");
        let recovered: Vec<Record> = std::iter::repeat_n(battle(Side::A), 10).chain(std::iter::repeat_n(battle(Side::B), 10)).collect();
        assert!(pressure(&recovered, Side::B).abs() < f64::EPSILON);
    }
}
