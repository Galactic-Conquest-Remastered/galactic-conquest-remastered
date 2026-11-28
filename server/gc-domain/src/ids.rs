//! Identifier and quantity newtypes: players, ships, timestamps, and credits.

use std::fmt;
use std::num::ParseIntError;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

/// A seat in the campaign, numbered from 0 by the server; serialized as a decimal string.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(into = "String", try_from = "String")]
pub struct PlayerId(u32);

/// A ship on one side, numbered from 1 and never reused; serialized as a decimal string.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(into = "String", try_from = "String")]
pub struct ShipId(u32);

/// Generates the shared numeric-id plumbing for a newtype.
macro_rules! numeric_id {
    ($name:ident) => {
        impl $name {
            /// Wraps a raw number.
            #[must_use]
            pub const fn new(raw: u32) -> Self {
                Self(raw)
            }

            /// The raw number.
            #[must_use]
            pub const fn get(self) -> u32 {
                self.0
            }
        }

        impl fmt::Display for $name {
            /// Renders the decimal number.
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                write!(f, "{}", self.0)
            }
        }

        impl FromStr for $name {
            type Err = ParseIntError;

            /// Parses a decimal number.
            fn from_str(text: &str) -> Result<Self, ParseIntError> {
                text.parse().map(Self)
            }
        }

        impl TryFrom<String> for $name {
            type Error = ParseIntError;

            /// Parses a decimal string.
            fn try_from(text: String) -> Result<Self, ParseIntError> {
                text.parse()
            }
        }

        impl From<$name> for String {
            /// Renders the decimal string.
            fn from(id: $name) -> String {
                id.to_string()
            }
        }
    };
}

numeric_id!(PlayerId);
numeric_id!(ShipId);

/// Milliseconds since the Unix epoch.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Default, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Millis(u64);

impl Millis {
    /// Wraps epoch milliseconds.
    #[must_use]
    pub const fn new(raw: u64) -> Self {
        Self(raw)
    }

    /// The raw epoch milliseconds.
    #[must_use]
    pub const fn get(self) -> u64 {
        self.0
    }

    /// This instant plus whole seconds.
    #[must_use]
    pub const fn plus_seconds(self, seconds: u32) -> Self {
        Self(self.0.saturating_add(seconds as u64 * 1000))
    }

    /// This instant plus milliseconds.
    #[must_use]
    pub const fn plus_millis(self, millis: u64) -> Self {
        Self(self.0.saturating_add(millis))
    }

    /// Milliseconds from `earlier` to this instant, or 0 when `earlier` is later.
    #[must_use]
    pub const fn since(self, earlier: Millis) -> u64 {
        self.0.saturating_sub(earlier.0)
    }
}

/// A non-negative credit amount; arithmetic that would go negative fails instead.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Default, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Credits(u64);

impl Credits {
    /// No credits.
    pub const ZERO: Credits = Credits(0);

    /// Wraps a credit amount.
    #[must_use]
    pub const fn new(raw: u64) -> Self {
        Self(raw)
    }

    /// The raw amount.
    #[must_use]
    pub const fn get(self) -> u64 {
        self.0
    }

    /// The sum, saturating at the maximum.
    #[must_use]
    pub const fn plus(self, other: Credits) -> Credits {
        Credits(self.0.saturating_add(other.0))
    }

    /// The difference, or `None` when `other` is larger.
    #[must_use]
    pub const fn minus(self, other: Credits) -> Option<Credits> {
        match self.0.checked_sub(other.0) {
            Some(left) => Some(Credits(left)),
            None => None,
        }
    }
}

impl fmt::Display for Credits {
    /// Renders the amount.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}", self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ids_serialize_as_decimal_strings() {
        assert_eq!(serde_json::to_string(&PlayerId::new(7)).unwrap(), r#""7""#);
        assert_eq!(serde_json::from_str::<ShipId>(r#""12""#).unwrap(), ShipId::new(12));
        assert!(serde_json::from_str::<ShipId>(r#""x""#).is_err());
    }

    #[test]
    fn credits_never_go_negative() {
        assert_eq!(Credits::new(5).minus(Credits::new(6)), None);
        assert_eq!(Credits::new(5).minus(Credits::new(5)), Some(Credits::ZERO));
    }
}
