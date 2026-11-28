//! Per-address rate limits for the routes worth guessing at, keyed by IPv4 address or IPv6 /64.

use std::collections::{HashMap, VecDeque};
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use axum::http::StatusCode;

use super::{ApiError, Peer};
use crate::address::Key;

/// Most addresses one limiter tracks. Once that many have hits inside the window, a new address is
/// refused until old entries expire, so a flood of addresses cannot grow the table or reset the
/// counts of addresses already tracked. A bigger table costs memory and longer sweeps.
const MAX_TRACKED: usize = 10_000;

/// Which per-address limit a guarded route counts against.
#[derive(Debug, Clone, Copy)]
pub(super) enum Gate {
    /// Joining.
    Join,
    /// Host registration and login.
    Auth,
    /// Battle tickets and the host leaving.
    Seat,
    /// WebSocket opens.
    Socket,
}

/// Per-address limits for the routes worth guessing at.
#[derive(Debug)]
pub struct Limits {
    /// Joining.
    pub join: Limiter,
    /// Host registration and login.
    pub auth: Limiter,
    /// Battle tickets and other seat-proof routes.
    pub seat: Limiter,
    /// WebSocket opens.
    pub socket: Limiter,
}

impl Default for Limits {
    /// The shipped limits.
    fn default() -> Self {
        let minute = Duration::from_secs(60);
        Self {
            join: Limiter::new(10, minute),
            auth: Limiter::new(20, minute),
            seat: Limiter::new(60, minute),
            socket: Limiter::new(30, minute),
        }
    }
}

impl Limits {
    /// The limiter a gate counts against.
    pub(super) fn of(&self, gate: Gate) -> &Limiter {
        match gate {
            Gate::Join => &self.join,
            Gate::Auth => &self.auth,
            Gate::Seat => &self.seat,
            Gate::Socket => &self.socket,
        }
    }
}

/// A sliding-window counter per remote address.
#[derive(Debug)]
pub struct Limiter {
    max: usize,
    window: Duration,
    hits: Mutex<Hits>,
}

impl Limiter {
    /// Allows `max` hits per address per `window`.
    #[must_use]
    pub fn new(max: usize, window: Duration) -> Self {
        Self { max, window, hits: Mutex::new(Hits { by_key: HashMap::new(), next_sweep: Instant::now() + window }) }
    }

    /// Counts a hit from the peer's address.
    ///
    /// # Errors
    /// Returns 429 when the address is over its limit, or when the table is full and the address is new.
    pub fn check(&self, peer: &Peer) -> Result<(), ApiError> {
        if self.admit(Key::of(peer.addr.ip()), Instant::now()) {
            Ok(())
        } else {
            Err(ApiError::new(StatusCode::TOO_MANY_REQUESTS, "rate_limited", "Too many requests; try again later"))
        }
    }

    /// Counts a hit from `key` at `now`; false when it is over the limit or there is no room to track it.
    fn admit(&self, key: Key, now: Instant) -> bool {
        let mut hits = self.hits.lock().unwrap_or_else(PoisonError::into_inner);
        hits.sweep(now, self.window);
        if !hits.by_key.contains_key(&key) && hits.by_key.len() >= MAX_TRACKED {
            return false;
        }
        let times = hits.by_key.entry(key).or_default();
        while times.front().is_some_and(|first| now.duration_since(*first) >= self.window) {
            times.pop_front();
        }
        if times.len() >= self.max {
            return false;
        }
        times.push_back(now);
        true
    }
}

/// The hit times of every tracked address, and when expired addresses are next dropped.
#[derive(Debug)]
struct Hits {
    by_key: HashMap<Key, VecDeque<Instant>>,
    next_sweep: Instant,
}

impl Hits {
    /// Drops addresses with no hit inside the window, at most once per window, so a big table is
    /// scanned once a window instead of on every request.
    fn sweep(&mut self, now: Instant, window: Duration) {
        if now < self.next_sweep {
            return;
        }
        self.by_key.retain(|_, times| times.back().is_some_and(|last| now.duration_since(*last) < window));
        self.next_sweep = now + window;
    }
}

#[cfg(test)]
mod tests {
    use std::net::{IpAddr, Ipv4Addr};

    use super::*;

    /// The limit key of the IPv4 address with this number.
    fn v4(n: u32) -> Key {
        Key::of(IpAddr::V4(Ipv4Addr::from(n)))
    }

    #[test]
    fn a_full_table_refuses_new_addresses_until_old_ones_expire() {
        let window = Duration::from_secs(60);
        let limiter = Limiter::new(5, window);
        let start = Instant::now();
        for n in 0..u32::try_from(MAX_TRACKED).unwrap() {
            assert!(limiter.admit(v4(n), start));
        }
        assert!(!limiter.admit(v4(u32::MAX), start), "the table grew past its cap");
        assert!(limiter.admit(v4(0), start), "an address already tracked was refused");
        assert!(limiter.admit(v4(u32::MAX), start + window * 2), "expired addresses were never dropped");
    }

    #[test]
    fn ipv6_addresses_in_one_64_share_one_budget() {
        let limiter = Limiter::new(2, Duration::from_secs(60));
        let now = Instant::now();
        let key = |text: &str| Key::of(text.parse().unwrap());
        assert!(limiter.admit(key("2001:db8::1"), now));
        assert!(limiter.admit(key("2001:db8::2"), now));
        assert!(!limiter.admit(key("2001:db8::3"), now), "a client rotating addresses in its /64 got a fresh budget");
        assert!(limiter.admit(key("2001:db8:0:1::1"), now));
    }
}
