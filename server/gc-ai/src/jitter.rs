//! Bounded randomness: keeps lower difficulties beatable and breaks ties so play is not fully predictable.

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

    /// `value` scaled by up to `amount` of itself either way.
    pub(crate) fn stretch(&mut self, value: f64) -> f64 {
        value * (1.0 + self.amount * self.unit())
    }

    /// A uniform draw from -1 to 1, or 0 when there is no jitter (so a noise-free level draws nothing).
    fn unit(&mut self) -> f64 {
        if self.amount <= 0.0 { 0.0 } else { self.rng.random_range(-1.0..=1.0) }
    }
}
