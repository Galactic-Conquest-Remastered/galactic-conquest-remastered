//! Connection health: the thresholds and the classification the server applies to each seat.

use serde::{Deserialize, Serialize};

use crate::ids::Millis;

/// Round trip at which a player sees a degraded-connection warning.
pub const PING_DEGRADED_MS: u32 = 180;
/// Round trip at which a commander's connection is flagged bad on the scoreboard.
pub const PING_BAD_MS: u32 = 400;
/// Heartbeat age after which a connected client counts as degraded.
pub const HEARTBEAT_DEGRADED_MS: u64 = 4_500;
/// Heartbeat age after which a client counts as losing its connection.
pub const HEARTBEAT_LOSING_MS: u64 = 6_500;
/// Heartbeat age after which a silent client counts as disconnected.
pub const HEARTBEAT_DISCONNECTED_MS: u64 = 15_000;

/// How healthy a seat's link to the server is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HealthStatus {
    /// Fine.
    #[default]
    Good,
    /// High ping or late heartbeats.
    Degraded,
    /// Heartbeats stopping, or dropped but within grace.
    Losing,
    /// Gone.
    Disconnected,
}

/// Server-tracked connection health of one seat.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Health {
    /// Current classification.
    pub status: HealthStatus,
    /// Last measured round trip.
    pub rtt_ms: Option<u32>,
    /// When the server last heard from the client.
    pub last_seen: Option<Millis>,
    /// When the seat started losing its connection, while it is.
    pub losing_since: Option<Millis>,
}

/// What the server knows about one seat's link at one moment.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Signal {
    /// True while the socket is open.
    pub socket_open: bool,
    /// Last reported round trip.
    pub rtt_ms: Option<u32>,
    /// Milliseconds since the last heartbeat, when one was ever received.
    pub heartbeat_age_ms: Option<u64>,
    /// Milliseconds the seat has been losing its connection, and the grace allowed.
    pub grace: Option<(u64, u64)>,
}

/// Classifies a seat's link: a closed socket is losing inside grace, else disconnected; an open
/// socket is judged by heartbeat age, then round trip.
#[must_use]
pub fn classify(signal: Signal) -> HealthStatus {
    if !signal.socket_open {
        return match signal.grace {
            Some((elapsed, grace)) if elapsed < grace => HealthStatus::Losing,
            _ => HealthStatus::Disconnected,
        };
    }
    match signal.heartbeat_age_ms {
        Some(age) if age >= HEARTBEAT_DISCONNECTED_MS => return HealthStatus::Disconnected,
        Some(age) if age >= HEARTBEAT_LOSING_MS => return HealthStatus::Losing,
        Some(age) if age >= HEARTBEAT_DEGRADED_MS => return HealthStatus::Degraded,
        _ => {}
    }
    match signal.rtt_ms {
        Some(rtt) if rtt >= PING_DEGRADED_MS => HealthStatus::Degraded,
        _ => HealthStatus::Good,
    }
}

/// True when a commander's link is bad enough to show on the scoreboard.
#[must_use]
pub fn commander_link_is_bad(health: &Health) -> bool {
    match health.status {
        HealthStatus::Losing | HealthStatus::Disconnected => true,
        HealthStatus::Degraded => health.rtt_ms.is_some_and(|rtt| rtt >= PING_BAD_MS),
        HealthStatus::Good => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open(rtt_ms: Option<u32>, heartbeat_age_ms: Option<u64>) -> Signal {
        Signal { socket_open: true, rtt_ms, heartbeat_age_ms, grace: None }
    }

    #[test]
    fn heartbeat_age_thresholds_are_inclusive() {
        assert_eq!(classify(open(None, Some(4_499))), HealthStatus::Good);
        assert_eq!(classify(open(None, Some(4_500))), HealthStatus::Degraded);
        assert_eq!(classify(open(None, Some(6_500))), HealthStatus::Losing);
        assert_eq!(classify(open(None, Some(15_000))), HealthStatus::Disconnected);
    }

    #[test]
    fn high_ping_degrades_a_fresh_link() {
        assert_eq!(classify(open(Some(179), Some(0))), HealthStatus::Good);
        assert_eq!(classify(open(Some(180), Some(0))), HealthStatus::Degraded);
    }

    #[test]
    fn a_closed_socket_is_losing_only_inside_grace() {
        let closed = |grace| Signal { socket_open: false, rtt_ms: None, heartbeat_age_ms: None, grace };
        assert_eq!(classify(closed(Some((4_999, 5_000)))), HealthStatus::Losing);
        assert_eq!(classify(closed(Some((5_000, 5_000)))), HealthStatus::Disconnected);
        assert_eq!(classify(closed(None)), HealthStatus::Disconnected);
    }
}
