//! Seat credentials: each seat gets one random token, kept only as its hash.

use std::collections::BTreeMap;

use gc_domain::PlayerId;
use serde::{Deserialize, Serialize};
use subtle::ConstantTimeEq as _;

use crate::ids::{hex, random_token, sha256};

/// Random bytes in a seat token; 256 bits, so a seat cannot be taken by guessing its credentials.
const SEAT_TOKEN_BYTES: usize = 32;

/// Every issued seat and the hash of its token.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Seats {
    /// The next seat number to hand out; seat numbers are never reused.
    next: u32,
    /// Seat to hex SHA-256 of its token.
    hashes: BTreeMap<PlayerId, String>,
}

impl Seats {
    /// Issues a new seat; the token is returned once and never stored.
    pub fn issue(&mut self) -> (PlayerId, String) {
        let player = PlayerId::new(self.next);
        self.next += 1;
        let token = random_token(SEAT_TOKEN_BYTES);
        self.hashes.insert(player, hex(&sha256(token.as_bytes())));
        (player, token)
    }

    /// Withdraws a seat that was never used, left, or was removed; its token never verifies again.
    pub fn revoke(&mut self, player: PlayerId) {
        self.hashes.remove(&player);
    }

    /// True when `token` is the seat's token.
    #[must_use]
    pub fn verify(&self, player: PlayerId, token: &str) -> bool {
        let Some(stored) = self.hashes.get(&player) else { return false };
        let given = hex(&sha256(token.as_bytes()));
        given.as_bytes().ct_eq(stored.as_bytes()).into()
    }

    /// Number of issued seats.
    #[must_use]
    pub fn len(&self) -> usize {
        self.hashes.len()
    }

    /// True before any seat is issued.
    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.hashes.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tokens_verify_only_for_their_own_seat() {
        let mut seats = Seats::default();
        let (first, token) = seats.issue();
        let (second, _) = seats.issue();
        assert_ne!(first, second);
        assert!(seats.verify(first, &token));
        assert!(!seats.verify(second, &token));
        assert!(!seats.verify(first, "nope"));
    }

    #[test]
    fn revoked_seats_never_verify_and_numbers_are_not_reused() {
        let mut seats = Seats::default();
        let (first, token) = seats.issue();
        seats.revoke(first);
        assert!(!seats.verify(first, &token));
        assert_ne!(seats.issue().0, first);
    }

    #[test]
    fn the_saved_form_holds_no_token() {
        let mut seats = Seats::default();
        let (_, token) = seats.issue();
        assert!(!serde_json::to_string(&seats).unwrap().contains(&token));
    }
}
