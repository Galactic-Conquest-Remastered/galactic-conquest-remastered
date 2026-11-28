//! Per-seat link tracking: open sockets, heartbeats, and round trips, classified into health.

use std::collections::HashMap;

use gc_domain::{Campaign, Health, HealthStatus, Millis, PlayerId, Role, Signal, classify};

/// A reported round trip has to move this much before it is published again.
const RTT_PUBLISH_STEP_MS: u32 = 50;

/// What the shell knows about one seat's link.
#[derive(Debug, Clone, Copy, Default)]
struct Link {
    sockets: u32,
    rtt_ms: Option<u32>,
    heartbeat: Option<Millis>,
    losing_since: Option<Millis>,
    status: Option<HealthStatus>,
}

/// Every seat's link.
#[derive(Debug, Default)]
pub struct Links {
    by_player: HashMap<PlayerId, Link>,
}

impl Links {
    /// Counts an opened socket; true when it is the seat's first.
    pub fn opened(&mut self, player: PlayerId, now: Millis) -> bool {
        let link = self.by_player.entry(player).or_default();
        link.sockets += 1;
        link.heartbeat = Some(now);
        link.sockets == 1
    }

    /// Counts a closed socket; true when it was the seat's last.
    pub fn closed(&mut self, player: PlayerId) -> bool {
        let Some(link) = self.by_player.get_mut(&player) else {
            return false;
        };
        link.sockets = link.sockets.saturating_sub(1);
        link.sockets == 0
    }

    /// Records a heartbeat and, when given, the client's measured round trip.
    pub fn heartbeat(&mut self, player: PlayerId, rtt_ms: Option<u32>, now: Millis) {
        let link = self.by_player.entry(player).or_default();
        link.heartbeat = Some(now);
        if rtt_ms.is_some() {
            link.rtt_ms = rtt_ms;
        }
    }

    /// True while any seat has an open socket, or a closed one not yet classified as disconnected.
    #[must_use]
    pub fn watching(&self) -> bool {
        self.by_player.values().any(Link::needs_sweep)
    }

    /// Classifies every playing seat that has had a link and returns the healths that changed enough to
    /// publish. Seats that never opened a socket here are left alone.
    pub fn sweep(&mut self, campaign: &Campaign, now: Millis) -> Vec<(PlayerId, Health)> {
        let grace_ms = u64::from(campaign.meta().settings.gameplay.elections.commander_disconnect_grace_seconds) * 1000;
        let mut changed = Vec::new();
        for (player, seat) in campaign.roster().iter() {
            if seat.role != Role::Player {
                continue;
            }
            let Some(link) = self.by_player.get_mut(&player) else {
                continue;
            };
            let health = link.classify(now, grace_ms);
            if worth_publishing(&seat.health, &health) {
                changed.push((player, health));
            }
        }
        self.by_player.retain(|player, link| link.sockets > 0 || campaign.roster().contains(*player));
        changed
    }
}

impl Link {
    /// True while the link may still change health: a socket is open, or it closed and is not yet
    /// classified as disconnected.
    fn needs_sweep(&self) -> bool {
        self.sockets > 0 || self.status != Some(HealthStatus::Disconnected)
    }

    /// Classifies the link, starting or clearing the losing window as the TS monitor did.
    fn classify(&mut self, now: Millis, grace_ms: u64) -> Health {
        let signal = |losing_since: Option<Millis>| Signal {
            socket_open: self.sockets > 0,
            rtt_ms: self.rtt_ms,
            heartbeat_age_ms: self.heartbeat.map(|at| now.since(at)),
            grace: Some((losing_since.map_or(0, |since| now.since(since)), grace_ms)),
        };
        let prelim = classify(signal(self.losing_since));
        self.losing_since = match prelim {
            HealthStatus::Losing | HealthStatus::Disconnected => Some(self.losing_since.unwrap_or(now)),
            HealthStatus::Good | HealthStatus::Degraded => None,
        };
        let status = classify(signal(self.losing_since));
        self.status = Some(status);
        Health { status, rtt_ms: self.rtt_ms, last_seen: self.heartbeat, losing_since: self.losing_since }
    }
}

/// True when the status or losing window changed, or the round trip moved by a full step.
fn worth_publishing(current: &Health, next: &Health) -> bool {
    let rtt_moved = match (current.rtt_ms, next.rtt_ms) {
        (Some(before), Some(after)) => before.abs_diff(after) >= RTT_PUBLISH_STEP_MS,
        (before, after) => before != after,
    };
    current.status != next.status || current.losing_since != next.losing_since || rtt_moved
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_closed_socket_is_losing_inside_grace_then_disconnected() {
        let mut link = Link { sockets: 0, heartbeat: Some(Millis::new(0)), ..Link::default() };
        assert_eq!(link.classify(Millis::new(1_000), 5_000).status, HealthStatus::Losing);
        assert_eq!(link.classify(Millis::new(7_000), 5_000).status, HealthStatus::Disconnected);
        assert_eq!(link.losing_since, Some(Millis::new(1_000)));
    }

    #[test]
    fn watching_ends_once_every_closed_link_is_disconnected() {
        let mut links = Links::default();
        let player = PlayerId::new(1);
        assert!(!links.watching(), "nobody has a link");
        links.opened(player, Millis::new(0));
        links.closed(player);
        assert!(links.watching(), "a closed socket is watched through its losing window");
        let link = links.by_player.get_mut(&player).unwrap();
        link.classify(Millis::new(1_000), 5_000);
        assert!(links.watching(), "still losing");
        links.by_player.get_mut(&player).unwrap().classify(Millis::new(7_000), 5_000);
        assert!(!links.watching(), "a disconnected seat needs no more sweeps");
    }

    #[test]
    fn small_round_trip_jitter_is_not_published() {
        let before = Health { rtt_ms: Some(100), ..Health::default() };
        assert!(!worth_publishing(&before, &Health { rtt_ms: Some(120), ..before }));
        assert!(worth_publishing(&before, &Health { rtt_ms: Some(160), ..before }));
    }
}
