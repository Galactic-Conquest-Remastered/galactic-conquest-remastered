//! Goals: the side's stance, what each target is worth to it, and which ship works toward which target.

use std::collections::BTreeMap;

use gc_content::Side;
use gc_domain::{ShipId, WinCondition};

use crate::gain;
use crate::level::Awareness;
use crate::map::Map;
use crate::state::{ATTACK_ODDS, Hull, State};

/// Value bias for free neutral worlds while any are left: they cost no battle, so they come first.
const EXPAND_BIAS: f64 = 1.5;
/// Value bias for the enemy capital under the capital rule: taking it ends the campaign.
const DECAPITATE_BIAS: f64 = 4.0;
/// Value bias, per unit of exposed worth, for an enemy ship that can reach one of our worlds next turn.
const DEFEND_BIAS: f64 = 2.0;

/// The side's broad aim.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Stance {
    /// Neutral worlds are still free to take.
    Expand,
    /// Only enemy worlds are left to take.
    Conquer,
    /// The capital rule: the enemy capital is the prize.
    Decapitate,
}

/// One target and what landing on it is worth.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Objective {
    /// The planet.
    pub(crate) target: usize,
    /// Its worth to the side, in planet units.
    pub(crate) value: f64,
}

/// A side's goals on one board.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Goals {
    side: Side,
    stance: Stance,
    awareness: Awareness,
}

impl Goals {
    /// The goals of `side` on this board.
    pub(crate) fn new(map: &Map, state: &State, side: Side, awareness: Awareness) -> Goals {
        Goals { side, stance: stance(map, state, side), awareness }
    }

    /// The side these goals belong to.
    pub(crate) fn side(self) -> Side {
        self.side
    }

    /// What landing on `planet` is worth to the side: the expected gain, biased by stance and threats.
    pub(crate) fn value(self, map: &Map, state: &State, planet: usize) -> f64 {
        gain::landing(map, state, self.side, planet) * self.bias(map, state, planet) + self.urgency(map, state, planet)
    }

    /// Every planet worth landing on.
    pub(crate) fn objectives(self, map: &Map, state: &State) -> Vec<Objective> {
        map.planets()
            .map(|target| Objective { target, value: self.value(map, state, target) })
            .filter(|objective| objective.value > 0.0)
            .collect()
    }

    /// The target each ship works toward: best value-over-distance first, each target once while ships remain.
    pub(crate) fn assign(self, map: &Map, state: &State) -> BTreeMap<ShipId, Objective> {
        let objectives = self.objectives(map, state);
        let mut pairs: Vec<(f64, Hull, Objective)> = state
            .fleet(self.side)
            .iter()
            .flat_map(|hull| objectives.iter().map(move |objective| (priority(map, hull.at(), *objective), *hull, *objective)))
            .collect();
        pairs.sort_by(|a, b| b.0.total_cmp(&a.0));
        let mut plan = BTreeMap::new();
        for (_, hull, objective) in &pairs {
            if !plan.contains_key(&hull.id()) && plan.values().all(|taken: &Objective| taken.target != objective.target) {
                plan.insert(hull.id(), *objective);
            }
        }
        for (_, hull, objective) in &pairs {
            plan.entry(hull.id()).or_insert(*objective);
        }
        plan
    }

    /// How well placed the side's ships are: each ship's best target value over its distance, summed.
    pub(crate) fn potential(self, map: &Map, state: &State) -> f64 {
        let objectives = self.objectives(map, state);
        let best = |hull: &Hull| objectives.iter().map(|objective| priority(map, hull.at(), *objective)).fold(0.0, f64::max);
        state.fleet(self.side).iter().map(best).sum()
    }

    /// Stance bias for one target.
    fn bias(self, map: &Map, state: &State, planet: usize) -> f64 {
        match self.stance {
            Stance::Expand if map.capturable(planet) && state.owner(planet).is_none() => EXPAND_BIAS,
            Stance::Decapitate if map.capital(self.side.opponent()) == Some(planet) => DECAPITATE_BIAS,
            _ => 1.0,
        }
    }

    /// Extra worth of striking an enemy ship that can reach one of our worlds next turn, scaled by the best one.
    fn urgency(self, map: &Map, state: &State, planet: usize) -> f64 {
        if self.awareness == Awareness::Myopic || !state.ship_at(self.side.opponent(), planet) {
            return 0.0;
        }
        let exposed = map.links(planet).iter().filter(|next| state.owner(**next) == Some(self.side)).map(|next| map.worth(self.side, *next)).fold(0.0, f64::max);
        ATTACK_ODDS * DEFEND_BIAS * exposed
    }
}

/// A target's value seen from planet `from`, divided by the jumps it needs plus one.
pub(crate) fn priority(map: &Map, from: usize, objective: Objective) -> f64 {
    objective.value / f64::from(1 + map.hops(from, objective.target))
}

/// The side's stance: the capital rule decides it; otherwise expand while neutral worlds remain.
fn stance(map: &Map, state: &State, side: Side) -> Stance {
    if map.win() == WinCondition::Capital && map.capital(side.opponent()).is_some() {
        return Stance::Decapitate;
    }
    let neutral_left = map.planets().any(|planet| map.capturable(planet) && state.owner(planet).is_none());
    if neutral_left { Stance::Expand } else { Stance::Conquer }
}

#[cfg(test)]
mod tests {
    use gc_content::Side;

    use super::Goals;
    use crate::fixture::{at, board};
    use crate::level::Awareness;

    #[test]
    fn the_capital_rule_makes_the_enemy_capital_the_best_target() {
        let (map, state, _) = board("classic", "capital", Side::A);
        let goals = Goals::new(&map, &state, Side::A, Awareness::Threats);
        let best = goals.objectives(&map, &state).into_iter().max_by(|a, b| a.value.total_cmp(&b.value)).expect("targets exist");
        assert_eq!(Some(best.target), map.capital(Side::B));
    }

    #[test]
    fn threat_awareness_values_striking_a_ship_beside_our_world() {
        let (map, mut state, _) = board("spec-line", "all-planets", Side::A);
        let w1 = at(&map, "w1");
        state.place_only_ship(Side::B, w1);
        let aware = Goals::new(&map, &state, Side::A, Awareness::Threats).value(&map, &state, w1);
        let myopic = Goals::new(&map, &state, Side::A, Awareness::Myopic).value(&map, &state, w1);
        assert!(aware > myopic, "aware {aware} > myopic {myopic}");
    }
}
