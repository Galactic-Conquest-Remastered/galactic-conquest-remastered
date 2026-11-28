//! Seats handed out by a join that have not opened a socket yet; one that never does is withdrawn.

use std::collections::HashMap;
use std::time::Duration;

use gc_domain::PlayerId;
use tokio::time::Instant;

/// New seats waiting for their first socket, with when each expires.
#[derive(Debug)]
pub struct Unclaimed {
    window: Duration,
    due: HashMap<PlayerId, Instant>,
}

impl Unclaimed {
    /// No seats waiting; each new one gets `window` to open its first socket.
    #[must_use]
    pub fn new(window: Duration) -> Self {
        Self { window, due: HashMap::new() }
    }

    /// Starts the claim window for a seat a join just handed out.
    pub fn issued(&mut self, player: PlayerId, now: Instant) {
        self.due.insert(player, now + self.window);
    }

    /// Ends the window: the seat opened a socket, or it is gone.
    pub fn forget(&mut self, player: PlayerId) {
        self.due.remove(&player);
    }

    /// The earliest expiry, for the actor's timer.
    #[must_use]
    pub fn next_due(&self) -> Option<Instant> {
        self.due.values().min().copied()
    }

    /// Removes and returns the seats whose window ended by `now`.
    pub fn take_expired(&mut self, now: Instant) -> Vec<PlayerId> {
        let expired: Vec<PlayerId> = self.due.iter().filter(|(_, at)| **at <= now).map(|(player, _)| *player).collect();
        for player in &expired {
            self.due.remove(player);
        }
        expired
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::CLAIM_WINDOW;

    #[test]
    fn a_seat_expires_only_after_its_window_unless_it_connects() {
        let start = Instant::now();
        let mut unclaimed = Unclaimed::new(CLAIM_WINDOW);
        let (ghost, player) = (PlayerId::new(1), PlayerId::new(2));
        unclaimed.issued(ghost, start);
        unclaimed.issued(player, start);
        unclaimed.forget(player);
        assert_eq!(unclaimed.next_due(), Some(start + CLAIM_WINDOW));
        assert_eq!(unclaimed.take_expired(start + Duration::from_secs(59)), Vec::<PlayerId>::new());
        assert_eq!(unclaimed.take_expired(start + CLAIM_WINDOW), vec![ghost]);
        assert_eq!(unclaimed.next_due(), None);
    }
}
