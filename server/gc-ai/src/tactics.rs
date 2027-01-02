//! Scored moves: what a jump is worth, including the share of a target's value it earns by closing on it.

use crate::state::Jump;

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

/// What closing `progress` jumps on a goal worth `value` adds to a move's score.
pub(crate) fn pull(value: f64, progress: f64) -> f64 {
    PULL * value * progress
}

/// Orders scored moves best first.
pub(crate) fn sort_best_first(scored: &mut [Scored]) {
    scored.sort_by(|a, b| b.score.total_cmp(&a.score));
}
