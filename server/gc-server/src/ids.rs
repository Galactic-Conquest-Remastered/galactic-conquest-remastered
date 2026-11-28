//! Random identifiers and secrets, and constant-time comparison.

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rand::RngCore as _;
use sha2::{Digest as _, Sha256};
use subtle::ConstantTimeEq as _;

/// Random bytes as unpadded base64url text.
#[must_use]
pub fn random_token(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    rand::rng().fill_bytes(&mut buffer);
    URL_SAFE_NO_PAD.encode(buffer)
}

/// Random bytes as lowercase hex.
#[must_use]
pub fn random_hex(bytes: usize) -> String {
    let mut buffer = vec![0u8; bytes];
    rand::rng().fill_bytes(&mut buffer);
    hex(&buffer)
}

/// A new campaign id: 12 random bytes, 16 base64url characters.
#[must_use]
pub fn new_campaign_id() -> String {
    random_token(12)
}

/// True for ids a join code accepts: 4 to 64 of `A-Z a-z 0-9 _ -`.
#[must_use]
pub fn is_campaign_id(id: &str) -> bool {
    (4..=64).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-')
}

/// SHA-256 of `text`.
#[must_use]
pub fn sha256(text: &[u8]) -> [u8; 32] {
    Sha256::digest(text).into()
}

/// Lowercase hex of `bytes`.
#[must_use]
pub fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut out, byte| {
        let _ = write!(out, "{byte:02x}");
        out
    })
}

/// Compares two secrets without leaking where they differ; lengths are hashed away first.
#[must_use]
pub fn secrets_match(given: &str, expected: &str) -> bool {
    sha256(given.as_bytes()).ct_eq(&sha256(expected.as_bytes())).into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn campaign_ids_fit_the_join_code_pattern() {
        assert!(is_campaign_id(&new_campaign_id()));
        assert!(!is_campaign_id("a/b"));
        assert!(!is_campaign_id("abc"));
    }

    #[test]
    fn secrets_compare_by_value() {
        assert!(secrets_match("abc", "abc"));
        assert!(!secrets_match("abc", "abd"));
        assert!(!secrets_match("", "abc"));
    }
}
