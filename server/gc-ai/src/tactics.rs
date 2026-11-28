//! Move choice: scores every jump by what landing gains now plus how far it brings the ship toward its goal.

use crate::goal::{Goals, Objective};
use crate::map::Map;
use crate::state::{Jump, State};

/// Share of a goal's value a ship earns per jump it closes; below 1 so a sure gain now beats a far promise.
const PULL: f64 = 0.4;

/// A move, or holding still, and its score.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Scored {
    /// The jump; `None` holds every ship.
    pub(crate) jump: Option<Jump>,
    /// Higher is better.
    pub(crate) score: f64,
}

/// Every jump the goals' side may make, plus holding still (score 0), best first.
pub(crate) fn ranked(map: &Map, state: &State, goals: Goals) -> Vec<Scored> {
    let plan = goals.assign(map, state);
    let mut scored: Vec<Scored> = state
        .jumps(map, goals.side())
        .into_iter()
        .map(|jump| Scored { jump: Some(jump), score: score(map, state, goals, plan.get(&jump.ship), jump) })
        .collect();
    scored.push(Scored { jump: None, score: 0.0 });
    sort_best_first(&mut scored);
    scored
}

/// Orders scored moves best first.
pub(crate) fn sort_best_first(scored: &mut [Scored]) {
    scored.sort_by(|a, b| b.score.total_cmp(&a.score));
}

/// One jump's score: the landing's worth now, plus a share of the ship's goal for each jump closer.
fn score(map: &Map, state: &State, goals: Goals, objective: Option<&Objective>, jump: Jump) -> f64 {
    let now = goals.value(map, state, jump.to);
    let pull = objective.filter(|goal| goal.target != jump.to).map_or(0.0, |goal| PULL * goal.value * progress(map, jump, goal.target));
    now + pull
}

/// Jumps the move closes toward `target`: 1 closer, 0 sideways, -1 away.
fn progress(map: &Map, jump: Jump, target: usize) -> f64 {
    f64::from(map.hops(jump.from, target)) - f64::from(map.hops(jump.to, target))
}

#[cfg(test)]
mod tests {
    use gc_content::Side;

    use super::ranked;
    use crate::fixture::{at, board};
    use crate::goal::Goals;
    use crate::level::Awareness;

    #[test]
    fn a_free_neutral_neighbor_outranks_every_other_move_when_no_ship_threatens_us() {
        let (map, mut state, _) = board("spec-line", "all-planets", Side::A);
        state.place_only_ship(Side::A, at(&map, "a2"));
        state.place_only_ship(Side::B, at(&map, "b2"));
        let goals = Goals::new(&map, &state, Side::A, Awareness::Threats);
        let best = ranked(&map, &state, goals)[0];
        assert_eq!(best.jump.map(|jump| jump.to), Some(at(&map, "n1")));
    }

    #[test]
    fn a_ship_far_from_every_target_steps_toward_one() {
        let (map, state, _) = board("full-galaxy-large", "all-planets", Side::B);
        let goals = Goals::new(&map, &state, Side::B, Awareness::Threats);
        let best = ranked(&map, &state, goals)[0].jump.expect("the side moves");
        let targets = goals.objectives(&map, &state);
        let nearest = |from: usize| targets.iter().map(|objective| map.hops(from, objective.target)).min().unwrap_or(u32::MAX);
        assert!(nearest(best.to) < nearest(best.from), "{best:?} moves toward a target");
    }
}
