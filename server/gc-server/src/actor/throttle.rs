//! Per-seat budgets: every command and every chat line makes the actor send sockets a frame, so one
//! seat may not send them faster than its [`Rate`].

use std::collections::HashMap;

use gc_domain::PlayerId;
use tokio::time::Instant;

/// How fast a seat earns budget back and how much it may spend at once.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rate {
    per_second: f64,
    burst: f64,
}

/// The command budget. The client paces its commands to 10 per one-second window
/// (`COMMANDS_PER_SECOND` in `client/src/net/FramePacer.ts`), which this matches; a lower rate would
/// refuse commands the client sends in normal use, a higher one lets a seat make every socket busier.
/// Fixed client windows of 10 can put 20 commands in one short span, and a stalled link can deliver
/// another 20 at once; a burst of 40 leaves room for both, and matches the 40 frames per second at
/// which a socket counts as flooding.
pub const COMMANDS: Rate = Rate { per_second: 10.0, burst: 40.0 };

/// The chat budget, shared by a seat's campaign and battle lines. People type well under one line a
/// second; five at once covers a quick exchange. Higher lets one seat bury the chat for everyone.
pub const CHAT: Rate = Rate { per_second: 1.0, burst: 5.0 };

/// One seat's budget: tokens left and when they were counted.
#[derive(Debug, Clone, Copy)]
struct Bucket {
    tokens: f64,
    at: Instant,
}

/// The budget of every seat that spent from it.
#[derive(Debug)]
pub struct Throttle {
    rate: Rate,
    buckets: HashMap<PlayerId, Bucket>,
}

impl Throttle {
    /// An empty set of budgets that each start full and refill at `rate`.
    #[must_use]
    pub fn new(rate: Rate) -> Self {
        Self { rate, buckets: HashMap::new() }
    }

    /// Spends one unit of the seat's budget at `now`; false, spending nothing, when it has none left.
    pub fn try_spend(&mut self, player: PlayerId, now: Instant) -> bool {
        let Rate { per_second, burst } = self.rate;
        let bucket = self.buckets.entry(player).or_insert(Bucket { tokens: burst, at: now });
        let earned = now.saturating_duration_since(bucket.at).as_secs_f64() * per_second;
        bucket.tokens = (bucket.tokens + earned).min(burst);
        bucket.at = now;
        if bucket.tokens < 1.0 {
            return false;
        }
        bucket.tokens -= 1.0;
        true
    }

    /// Forgets a seat that left.
    pub fn forget(&mut self, player: PlayerId) {
        self.buckets.remove(&player);
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    /// How many of `count` units spent at `now` the seat may spend.
    fn spent(throttle: &mut Throttle, count: u32, now: Instant) -> u32 {
        (0..count).map(|_| u32::from(throttle.try_spend(PlayerId::new(0), now))).sum()
    }

    #[test]
    fn a_seat_may_burst_then_only_earns_its_rate_back() {
        let mut throttle = Throttle::new(COMMANDS);
        let start = Instant::now();
        assert_eq!(spent(&mut throttle, 50, start), 40);
        assert_eq!(spent(&mut throttle, 50, start + Duration::from_millis(500)), 5);
        assert_eq!(spent(&mut throttle, 50, start + Duration::from_secs(60)), 40, "an idle seat earns more than its burst");
    }

    #[test]
    fn ten_commands_in_every_one_second_window_are_never_refused() {
        let mut throttle = Throttle::new(COMMANDS);
        let start = Instant::now();
        for second in 0..30 {
            let window = start + Duration::from_secs(second);
            assert_eq!(spent(&mut throttle, 10, window + Duration::from_millis(999)), 10, "window {second}");
        }
    }

    #[test]
    fn chat_allows_a_short_burst_then_one_line_a_second() {
        let mut throttle = Throttle::new(CHAT);
        let start = Instant::now();
        assert_eq!(spent(&mut throttle, 10, start), 5);
        assert_eq!(spent(&mut throttle, 10, start + Duration::from_secs(1)), 1);
    }
}
