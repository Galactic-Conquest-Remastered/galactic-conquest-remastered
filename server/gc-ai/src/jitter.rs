//! Bounded randomness: keeps lower difficulties beatable, breaks ties so play is not fully predictable, and draws the shop's
//! purchases.

use rand::{Rng, RngCore};

/// A random source and how far it may move a score.
pub(crate) struct Jitter<'a> {
    amount: f64,
    rng: &'a mut dyn RngCore,
}

impl<'a> Jitter<'a> {
    /// Jitter of at most `amount`; 0 changes nothing.
    pub(crate) fn new(amount: f64, rng: &'a mut dyn RngCore) -> Self {
        Jitter { amount, rng }
    }

    /// `score` moved by up to `amount` either way.
    pub(crate) fn shift(&mut self, score: f64) -> f64 {
        score + self.amount * self.unit()
    }

    /// An index drawn with chance in proportion to its weight; `None` when no weight is above 0. Draws at every
    /// level, since the shop's mix comes from it rather than from noise.
    pub(crate) fn draw(&mut self, weights: &[f64]) -> Option<usize> {
        let total: f64 = weights.iter().filter(|weight| weight.is_finite() && **weight > 0.0).sum();
        if total <= 0.0 {
            return None;
        }
        let mut target = self.rng.random_range(0.0..total);
        for (index, weight) in weights.iter().enumerate() {
            if !weight.is_finite() || *weight <= 0.0 {
                continue;
            }
            if target < *weight {
                return Some(index);
            }
            target -= weight;
        }
        weights.iter().rposition(|weight| weight.is_finite() && *weight > 0.0)
    }

    /// A uniform draw from -1 to 1, or 0 when there is no jitter (so a noise-free level draws nothing).
    fn unit(&mut self) -> f64 {
        if self.amount <= 0.0 { 0.0 } else { self.rng.random_range(-1.0..=1.0) }
    }
}
