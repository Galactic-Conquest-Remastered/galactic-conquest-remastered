//! Kyber accounts barred from one campaign, kept only as salted digests under that campaign's own salt.

use std::collections::BTreeSet;
use std::fmt::Write as _;

use rand::RngCore;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// Banned Kyber user ids as SHA-256 digests; the salt is drawn per campaign, so digests never match across campaigns.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bans {
    /// Hex salt, drawn on the first ban.
    salt: String,
    /// Hex digests of salt and user id.
    digests: BTreeSet<String>,
}

impl Bans {
    /// Bars a Kyber user id, drawing the campaign's salt from `rng` on first use.
    pub fn insert(&mut self, user_id: &str, rng: &mut dyn RngCore) {
        if self.salt.is_empty() {
            let mut salt = [0u8; 16];
            rng.fill_bytes(&mut salt);
            self.salt = hex(&salt);
        }
        let digest = self.digest(user_id);
        self.digests.insert(digest);
    }

    /// True when the Kyber user id is barred.
    #[must_use]
    pub fn contains(&self, user_id: &str) -> bool {
        !self.salt.is_empty() && self.digests.contains(&self.digest(user_id))
    }

    /// The salted digest of a user id; the raw id is never kept.
    fn digest(&self, user_id: &str) -> String {
        hex(&Sha256::new().chain_update(self.salt.as_bytes()).chain_update(user_id.as_bytes()).finalize())
    }
}

/// Lowercase hex of `bytes`.
fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::with_capacity(bytes.len() * 2), |mut out, byte| {
        let _ = write!(out, "{byte:02x}");
        out
    })
}
