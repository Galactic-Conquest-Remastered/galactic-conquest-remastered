//! The two neutral side slots (`a`, `b`) and a pair of values keyed by them.

use std::fmt;
use std::ops::{Index, IndexMut};

use serde::{Deserialize, Serialize};

/// One of the two side slots; the era decides which faction plays each.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Side {
    /// Slot `a`.
    A,
    /// Slot `b`.
    B,
}

impl Side {
    /// Both slots in their fixed iteration order.
    pub const BOTH: [Side; 2] = [Side::A, Side::B];

    /// The other slot.
    #[must_use]
    pub const fn opponent(self) -> Side {
        match self {
            Side::A => Side::B,
            Side::B => Side::A,
        }
    }

    /// The slot letter used in files and on the wire.
    #[must_use]
    pub const fn letter(self) -> &'static str {
        match self {
            Side::A => "a",
            Side::B => "b",
        }
    }
}

impl fmt::Display for Side {
    /// Renders the slot letter.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.letter())
    }
}

/// One value per side slot, serialized as `{ "a": .., "b": .. }`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Hash, Serialize, Deserialize)]
pub struct PerSide<T> {
    a: T,
    b: T,
}

impl<T> PerSide<T> {
    /// Pairs a value for slot `a` with one for slot `b`.
    pub const fn new(a: T, b: T) -> Self {
        Self { a, b }
    }

    /// Builds both values from a function of the side.
    pub fn from_fn(mut make: impl FnMut(Side) -> T) -> Self {
        Self { a: make(Side::A), b: make(Side::B) }
    }

    /// Transforms both values, keeping their sides.
    pub fn map<U>(self, mut f: impl FnMut(Side, T) -> U) -> PerSide<U> {
        PerSide { a: f(Side::A, self.a), b: f(Side::B, self.b) }
    }

    /// Iterates `(side, value)` in slot order.
    pub fn iter(&self) -> impl Iterator<Item = (Side, &T)> {
        [(Side::A, &self.a), (Side::B, &self.b)].into_iter()
    }

    /// Returns the pair with the two values exchanged.
    #[must_use]
    pub fn swapped(self) -> Self {
        Self { a: self.b, b: self.a }
    }
}

impl<T> Index<Side> for PerSide<T> {
    type Output = T;

    /// Borrows the value for `side`.
    fn index(&self, side: Side) -> &T {
        match side {
            Side::A => &self.a,
            Side::B => &self.b,
        }
    }
}

impl<T> IndexMut<Side> for PerSide<T> {
    /// Mutably borrows the value for `side`.
    fn index_mut(&mut self, side: Side) -> &mut T {
        match side {
            Side::A => &mut self.a,
            Side::B => &mut self.b,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opponent_of_each_side_is_the_other() {
        assert_eq!(Side::A.opponent(), Side::B);
        assert_eq!(Side::B.opponent(), Side::A);
    }

    #[test]
    fn per_side_serializes_as_an_a_b_object() {
        let pair = PerSide::new(1, 2);
        assert_eq!(serde_json::to_string(&pair).unwrap(), r#"{"a":1,"b":2}"#);
    }

    #[test]
    fn swapped_exchanges_values() {
        assert_eq!(PerSide::new("x", "y").swapped(), PerSide::new("y", "x"));
    }
}
