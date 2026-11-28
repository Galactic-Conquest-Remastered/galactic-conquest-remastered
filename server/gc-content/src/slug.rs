//! Kebab-case identifiers used for galaxies, factions, and shop items.

use std::borrow::Borrow;
use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};

/// A non-empty kebab-case identifier such as `rebel-alliance` or `gun-tier`.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Slug(String);

/// A string that is not a kebab-case slug.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("\"{0}\" is not a kebab-case slug")]
pub struct SlugError(String);

impl Slug {
    /// Validates `text` as a kebab-case slug.
    ///
    /// # Errors
    /// Returns [`SlugError`] when `text` is empty or not lowercase words joined by single dashes.
    pub fn parse(text: &str) -> Result<Self, SlugError> {
        if is_slug(text) { Ok(Self(text.to_owned())) } else { Err(SlugError(text.to_owned())) }
    }

    /// The identifier text.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// True for `^[a-z0-9]+(?:-[a-z0-9]+)*$`.
#[must_use]
pub fn is_slug(text: &str) -> bool {
    !text.is_empty()
        && text.split('-').all(|word| !word.is_empty() && word.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()))
}

impl TryFrom<String> for Slug {
    type Error = SlugError;

    /// Validates an owned string as a slug.
    fn try_from(text: String) -> Result<Self, SlugError> {
        if is_slug(&text) { Ok(Self(text)) } else { Err(SlugError(text)) }
    }
}

impl FromStr for Slug {
    type Err = SlugError;

    /// Validates a borrowed string as a slug.
    fn from_str(text: &str) -> Result<Self, SlugError> {
        Self::parse(text)
    }
}

impl From<Slug> for String {
    /// Unwraps the identifier text.
    fn from(slug: Slug) -> String {
        slug.0
    }
}

impl AsRef<str> for Slug {
    /// Borrows the identifier text.
    fn as_ref(&self) -> &str {
        &self.0
    }
}

impl Borrow<str> for Slug {
    /// Lets maps keyed by `Slug` be looked up by `&str`.
    fn borrow(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for Slug {
    /// Renders the identifier text.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_lowercase_words_joined_by_dashes() {
        for good in ["classic", "galaxy-60", "rebel-alliance", "a1-b2-c3"] {
            assert!(is_slug(good), "{good}");
        }
    }

    #[test]
    fn rejects_empty_uppercase_spaces_and_stray_dashes() {
        for bad in ["", "Classic", "two words", "-lead", "trail-", "dou--ble", "under_score", "é"] {
            assert!(!is_slug(bad), "{bad}");
        }
    }

    #[test]
    fn deserializing_a_bad_slug_fails() {
        assert!(serde_json::from_str::<Slug>(r#""Not A Slug""#).is_err());
    }
}
