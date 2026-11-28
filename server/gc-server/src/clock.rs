//! The time campaigns run on: the system clock, or a wall clock that moves with tokio's clock for tests.

use std::time::{SystemTime, UNIX_EPOCH};

use gc_domain::Millis;
use tokio::time::Instant;

/// Where a campaign reads wall time; timers always run on tokio's clock, which a paused test runtime controls.
#[derive(Debug, Clone, Copy, Default)]
pub enum Clock {
    /// Wall time from the system clock.
    #[default]
    System,
    /// Wall time that was `wall` at tokio's `origin` and moves with tokio's clock, so pausing and advancing
    /// tokio's clock also stops and advances wall time.
    Tokio {
        /// Tokio's clock when wall time was `wall`.
        origin: Instant,
        /// Wall time at `origin`.
        wall: Millis,
    },
}

impl Clock {
    /// The system clock.
    #[must_use]
    pub fn system() -> Self {
        Self::System
    }

    /// A wall clock that starts at the system time now and then moves only with tokio's clock.
    #[must_use]
    pub fn tokio() -> Self {
        Self::Tokio { origin: Instant::now(), wall: system_millis() }
    }

    /// Wall time in milliseconds since the Unix epoch.
    #[must_use]
    pub fn now(&self) -> Millis {
        match self {
            Self::System => system_millis(),
            Self::Tokio { origin, wall } => wall.plus_millis(u64::try_from(origin.elapsed().as_millis()).unwrap_or(u64::MAX)),
        }
    }

    /// Monotonic time for timers.
    #[must_use]
    pub fn instant(&self) -> Instant {
        Instant::now()
    }
}

/// Milliseconds since the Unix epoch from the system clock.
#[must_use]
pub fn system_millis() -> Millis {
    let elapsed = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
    Millis::new(u64::try_from(elapsed.as_millis()).unwrap_or(u64::MAX))
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    /// A tokio-following clock stands still while tokio's clock is paused and moves when it advances.
    #[tokio::test(start_paused = true)]
    async fn a_tokio_clock_moves_only_with_tokio_time() {
        let clock = Clock::tokio();
        let start = clock.now();
        std::thread::sleep(Duration::from_millis(20));
        assert_eq!(clock.now(), start, "a paused tokio clock moved the wall time");
        tokio::time::advance(Duration::from_secs(60)).await;
        assert_eq!(clock.now(), start.plus_millis(60_000));
    }
}
