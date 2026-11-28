//! The planning timer: off, running toward a deadline, or paused with time left.

use serde::{Deserialize, Serialize};

use crate::ids::Millis;

/// State of the planning countdown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "lowercase")]
pub enum Timer {
    /// No time limit (`turnSeconds` is 0).
    Off,
    /// Counting down.
    Running {
        /// When planning ends.
        deadline: Millis,
    },
    /// Stopped by the host, or while the campaign is short of players.
    Paused {
        /// Milliseconds left when it stopped.
        remaining_ms: u64,
        /// Who stopped it.
        cause: PauseCause,
    },
}

/// Why the countdown stopped; only an automatic pause resumes automatically.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PauseCause {
    /// The host paused it.
    Host,
    /// A side has no connected player (in singleplayer: nobody is connected).
    Empty,
}

/// The planning window's start time and countdown.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Clock {
    started_at: Millis,
    timer: Timer,
}

impl Clock {
    /// Starts a planning window at `now` with `seconds` to plan; 0 means no limit.
    #[must_use]
    pub fn start(now: Millis, seconds: u32) -> Self {
        let timer = if seconds == 0 { Timer::Off } else { Timer::Running { deadline: now.plus_seconds(seconds) } };
        Self { started_at: now, timer }
    }

    /// When the planning window opened.
    #[must_use]
    pub fn started_at(&self) -> Millis {
        self.started_at
    }

    /// The countdown state.
    #[must_use]
    pub fn timer(&self) -> Timer {
        self.timer
    }

    /// The running deadline, if any.
    #[must_use]
    pub fn deadline(&self) -> Option<Millis> {
        match self.timer {
            Timer::Running { deadline } => Some(deadline),
            Timer::Off | Timer::Paused { .. } => None,
        }
    }

    /// Freezes a running countdown; returns true when it changed.
    pub fn pause(&mut self, now: Millis, cause: PauseCause) -> bool {
        match self.timer {
            Timer::Running { deadline } => {
                self.timer = Timer::Paused { remaining_ms: deadline.since(now), cause };
                true
            }
            Timer::Paused { remaining_ms, cause: PauseCause::Empty } if cause == PauseCause::Host => {
                self.timer = Timer::Paused { remaining_ms, cause: PauseCause::Host };
                true
            }
            _ => false,
        }
    }

    /// Restarts a paused countdown; an automatic resume leaves a host pause alone. Returns true when it changed.
    pub fn resume(&mut self, now: Millis, cause: PauseCause) -> bool {
        let Timer::Paused { remaining_ms, cause: paused_by } = self.timer else { return false };
        if cause == PauseCause::Empty && paused_by == PauseCause::Host {
            return false;
        }
        self.timer = Timer::Running { deadline: now.plus_millis(remaining_ms) };
        true
    }

    /// Milliseconds left on the countdown, running or paused; `None` without a time limit.
    #[must_use]
    pub fn remaining_ms(&self, now: Millis) -> Option<u64> {
        match self.timer {
            Timer::Off => None,
            Timer::Running { deadline } => Some(deadline.since(now)),
            Timer::Paused { remaining_ms, .. } => Some(remaining_ms),
        }
    }

    /// True when a running countdown has reached its deadline.
    #[must_use]
    pub fn expired(&self, now: Millis) -> bool {
        self.deadline().is_some_and(|deadline| now >= deadline)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zero_seconds_means_no_timer() {
        let clock = Clock::start(Millis::new(1000), 0);
        assert_eq!(clock.timer(), Timer::Off);
        assert!(!clock.expired(Millis::new(u64::MAX)));
    }

    #[test]
    fn expires_exactly_at_the_deadline() {
        let clock = Clock::start(Millis::new(1000), 10);
        assert!(!clock.expired(Millis::new(10_999)));
        assert!(clock.expired(Millis::new(11_000)));
    }

    #[test]
    fn pause_keeps_the_time_left_and_resume_restores_it() {
        let mut clock = Clock::start(Millis::new(0), 10);
        assert!(clock.pause(Millis::new(4000), PauseCause::Empty));
        assert!(!clock.expired(Millis::new(1_000_000)));
        assert!(clock.resume(Millis::new(50_000), PauseCause::Empty));
        assert_eq!(clock.deadline(), Some(Millis::new(56_000)));
    }

    #[test]
    fn pausing_twice_or_resuming_a_running_clock_does_nothing() {
        let mut clock = Clock::start(Millis::new(0), 10);
        assert!(!clock.resume(Millis::new(5), PauseCause::Host));
        assert!(clock.pause(Millis::new(1), PauseCause::Host));
        assert!(!clock.pause(Millis::new(2), PauseCause::Empty));
    }

    #[test]
    fn reconnecting_players_do_not_undo_a_host_pause() {
        let mut clock = Clock::start(Millis::new(0), 10);
        clock.pause(Millis::new(1), PauseCause::Host);
        assert!(!clock.resume(Millis::new(2), PauseCause::Empty));
        assert!(clock.resume(Millis::new(3), PauseCause::Host));
    }
}
