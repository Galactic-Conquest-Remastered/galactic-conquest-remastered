//! Lookahead: re-ranks the best moves by playing a few turns of the model against the opponent's likely replies.
//!
//! Turns are simultaneous, so the opponent cannot react to our move. Its reply is predicted from its own goals on
//! the board we can see, weighted toward its best options. Battles are chance nodes at the model's even odds.

use gc_content::{PerSide, Side};

use crate::gain::{SHIP_WORTH, WIN_WORTH, credit_worth};
use crate::goal::Goals;
use crate::level::Awareness;
use crate::map::Map;
use crate::state::{Jump, Outcome, State};
use crate::tactics::{self, Scored};

/// Best own moves the search re-ranks; more widens the search linearly.
const CANDIDATES: usize = 6;
/// How likely the opponent's best, second, and third replies are; together they cover most of its sensible play.
const REPLY_WEIGHTS: [f64; 3] = [0.6, 0.25, 0.15];
/// Share of ship placement (goal value over distance) in the board score; ownership and ships count fully.
const POTENTIAL_RATE: f64 = 0.3;

/// The top candidates re-scored by playing `turns` turns ahead, best first.
pub(crate) fn rerank(map: &Map, state: &State, side: Side, candidates: &[Scored], turns: u32) -> Vec<Scored> {
    let mut best: Vec<Scored> = candidates
        .iter()
        .take(CANDIDATES)
        .map(|candidate| Scored { jump: candidate.jump, score: expected(map, state, side, candidate.jump, turns) })
        .collect();
    tactics::sort_best_first(&mut best);
    best
}

/// The board score `turns` turns after `side` makes `ours`, averaged over the opponent's likely replies.
fn expected(map: &Map, state: &State, side: Side, ours: Option<Jump>, turns: u32) -> f64 {
    let replies = predicted(map, state, side.opponent());
    let total: f64 = replies.iter().map(|(weight, _)| weight).sum();
    replies
        .iter()
        .map(|(weight, theirs)| {
            let orders = PerSide::from_fn(|each| if each == side { ours } else { *theirs });
            weight / total * average(map, &state.play(map, &orders), side, turns.saturating_sub(1))
        })
        .sum()
}

/// A side's likely moves on this board and how likely each is.
fn predicted(map: &Map, state: &State, side: Side) -> Vec<(f64, Option<Jump>)> {
    let goals = Goals::new(map, state, side, Awareness::Threats);
    tactics::ranked(map, state, goals).into_iter().zip(REPLY_WEIGHTS).map(|(scored, weight)| (weight, scored.jump)).collect()
}

/// The chance-weighted board score over a turn's outcomes, each played on for `turns` more turns.
fn average(map: &Map, outcomes: &[Outcome], side: Side, turns: u32) -> f64 {
    outcomes.iter().map(|outcome| outcome.chance * future(map, &outcome.state, side, turns)).sum()
}

/// The board score after both sides play their best predicted move for `turns` turns.
fn future(map: &Map, state: &State, side: Side, turns: u32) -> f64 {
    if turns == 0 || state.winner().is_some() {
        return standing(map, state, side);
    }
    let orders = PerSide::from_fn(|each| predicted(map, state, each).first().and_then(|(_, jump)| *jump));
    average(map, &state.play(map, &orders), side, turns - 1)
}

/// How far ahead `side` is: a win or loss, else worlds, ships, credits, and placement against the enemy's.
pub(crate) fn standing(map: &Map, state: &State, side: Side) -> f64 {
    match state.winner() {
        Some(winner) if winner == side => WIN_WORTH,
        Some(_) => -WIN_WORTH,
        None => strength(map, state, side) - strength(map, state, side.opponent()),
    }
}

/// One side's holdings and placement in planet units.
fn strength(map: &Map, state: &State, side: Side) -> f64 {
    let worlds: f64 = map.planets().filter(|planet| state.owner(*planet) == Some(side)).map(|planet| map.worth(side, planet)).sum();
    let ships = u32::try_from(state.fleet(side).len().min(map.max_ships())).unwrap_or(u32::MAX);
    let placement = Goals::new(map, state, side, Awareness::Threats).potential(map, state);
    worlds + SHIP_WORTH * f64::from(ships) + credit_worth(map, state.credits(side)) + POTENTIAL_RATE * placement
}

#[cfg(test)]
mod tests {
    use gc_content::Side;

    use super::{CANDIDATES, rerank, standing};
    use gc_content::PerSide;

    use crate::fixture::{at, board};
    use crate::gain::WIN_WORTH;
    use crate::state::Jump;
    use crate::goal::Goals;
    use crate::level::Awareness;
    use crate::tactics::ranked;

    #[test]
    fn rerank_keeps_the_best_candidates_best_first() {
        let (map, state, _) = board("classic", "all-planets", Side::A);
        let candidates = ranked(&map, &state, Goals::new(&map, &state, Side::A, Awareness::Threats));
        let best = rerank(&map, &state, Side::A, &candidates, 2);
        assert!(!best.is_empty() && best.len() <= CANDIDATES);
        assert!(best.windows(2).all(|pair| pair[0].score >= pair[1].score));
    }

    /// The comeback bonus rewards losing streaks, but the model never sees it: every lost battle scores below the same
    /// battle won, so the lookahead never steers toward a loss.
    #[test]
    fn a_lost_battle_always_scores_below_the_same_battle_won() {
        let (map, mut state, _) = board("spec-line", "all-planets", Side::A);
        let (n1, b2, bcap) = (at(&map, "n1"), at(&map, "b2"), at(&map, "bcap"));
        state.set_owner(n1, Some(Side::A));
        state.place_only_ship(Side::A, n1);
        for target in [b2, bcap] {
            let hull = state.fleet(Side::A)[0];
            let orders = PerSide::from_fn(|side| (side == Side::A).then_some(Jump { ship: hull.id(), from: hull.at(), to: target }));
            let outcomes = state.play(&map, &orders);
            let score = |won: bool| {
                let outcome = outcomes.iter().find(|outcome| (outcome.state.owner(target) == Some(Side::A)) == won).expect("both results");
                standing(&map, &outcome.state, Side::A)
            };
            assert!(score(true) > score(false), "attack on {target}");
        }
    }

    #[test]
    fn a_fresh_board_scores_short_of_a_win() {
        let (map, state, _) = board("classic", "all-planets", Side::A);
        assert!(standing(&map, &state, Side::A).abs() < WIN_WORTH);
    }
}
