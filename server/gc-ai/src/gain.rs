//! Expected gain of landing a ship on a planet, in planet-worth units, under the model's even battle odds.

use gc_content::Side;
use gc_domain::WinCondition;

use crate::map::Map;
use crate::state::{ATTACK_ODDS, State};

/// Worth of a ship in planet units: it costs about one and a half capture rewards.
pub(crate) const SHIP_WORTH: f64 = 1.5;
/// Worth of winning the campaign; large enough to outweigh every other term.
pub(crate) const WIN_WORTH: f64 = 100.0;

/// What landing a ship of `side` on `to` is expected to gain: a free capture and its conquer credit, or an attack's even gamble.
pub(crate) fn landing(map: &Map, state: &State, side: Side, to: usize) -> f64 {
    let enemy = side.opponent();
    if state.ship_at(enemy, to) {
        return orbit(map, state, side, to);
    }
    if state.owner(to) == Some(enemy) {
        let pay = map.payout(to);
        let won = map.swing(side, to) + credit_worth(map, pay.win) + decisive(map, state, side, to);
        return ATTACK_ODDS * won + (1.0 - ATTACK_ODDS) * (credit_worth(map, pay.loss) - SHIP_WORTH);
    }
    if map.capturable(to) && state.owner(to).is_none() {
        return map.worth(side, to) + credit_worth(map, map.conquer(to)) + decisive(map, state, side, to);
    }
    0.0
}

/// An attack on a planet an enemy ship guards: winning kills it and takes the world; losing costs our ship.
fn orbit(map: &Map, state: &State, side: Side, to: usize) -> f64 {
    let owner = state.owner(to);
    let world = match owner {
        _ if !map.capturable(to) => 0.0,
        Some(holder) if holder == side => 0.0,
        Some(_) => map.swing(side, to) + credit_worth(map, map.payout(to).win),
        None => map.worth(side, to) + credit_worth(map, map.conquer(to)),
    };
    let won = world + SHIP_WORTH + if map.capturable(to) { decisive(map, state, side, to) } else { 0.0 };
    ATTACK_ODDS * won + (1.0 - ATTACK_ODDS) * (credit_worth(map, map.payout(to).loss) - SHIP_WORTH)
}

/// [`WIN_WORTH`] when owning `to` would win the campaign for `side`, else 0.
pub(crate) fn decisive(map: &Map, state: &State, side: Side, to: usize) -> f64 {
    let wins = match map.win() {
        WinCondition::Capital => map.capital(side.opponent()) == Some(to),
        WinCondition::AllPlanets => map.planets().filter(|planet| map.capturable(*planet) && *planet != to).all(|planet| state.owner(planet) == Some(side)),
    };
    if wins { WIN_WORTH } else { 0.0 }
}

/// Credits in planet-worth units: a ship's cost buys one ship.
#[expect(clippy::cast_precision_loss, reason = "credit amounts are far below 2^52")]
pub(crate) fn credit_worth(map: &Map, credits: u64) -> f64 {
    worth_of_credits(credits as f64, map.ship_cost())
}

/// Planet-worth units of `credits` when a ship costs `ship_cost`; nothing when ships are free.
#[expect(clippy::cast_precision_loss, reason = "credit amounts are far below 2^52")]
pub(crate) fn worth_of_credits(credits: f64, ship_cost: u64) -> f64 {
    if ship_cost == 0 {
        return 0.0;
    }
    credits / ship_cost as f64 * SHIP_WORTH
}

#[cfg(test)]
mod tests {
    use gc_content::Side;

    use super::{credit_worth, landing};
    use crate::fixture::{at, board};

    #[test]
    fn landing_on_a_neutral_world_counts_its_conquer_credit() {
        let (map, state, _) = board("spec-line", "all-planets", Side::A);
        let n1 = at(&map, "n1");
        let gain = landing(&map, &state, Side::A, n1);
        assert!(map.conquer(n1) > 0);
        assert!((gain - map.worth(Side::A, n1) - credit_worth(&map, map.conquer(n1))).abs() < 1e-9);
    }
}
