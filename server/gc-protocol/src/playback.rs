//! How long the client animates a batch of events; the server waits this long before a battle starts.

use gc_domain::Event;

/// Ship turn, hyperspace entry, lane bolt, and exit per move.
pub const MOTION_MS_PER_MOVE: u64 = 3000;
/// Wind-up before a jump (camera settles, hull charges).
pub const MOTION_MS_WINDUP: u64 = 1200;
/// Pre-jump orbit out to the lane and the turn onto it (worst case about 4.6 s).
pub const MOTION_MS_PRE_JUMP: u64 = 5000;
/// Post-jump turn and orbit to the parking spot (worst case about 4.2 s).
pub const MOTION_MS_ARRIVAL: u64 = 4500;
/// Focus on a newly revealed purchased ship.
pub const MOTION_MS_PER_PURCHASE: u64 = 1650;
/// One ship explosion.
pub const MOTION_MS_PER_DESTROY: u64 = 1400;
/// A respawned ship's focus and fade-in.
pub const MOTION_MS_PER_REGEN: u64 = 1550;
/// A focus on a ship still waiting to respawn.
pub const MOTION_MS_PER_WAITING: u64 = 1650;
/// A comeback bonus's focus on the loser's ship; one shown on a respawn plays inside that respawn's beat.
pub const MOTION_MS_PER_COMEBACK: u64 = 1650;
/// One planet's color transition.
pub const MOTION_MS_PER_CAPTURE: u64 = 1300;
/// Pad after the last animation before battle UI may start.
pub const MOTION_PAD_MS: u64 = 300;

/// Animation time for `events` plus `revealed_purchases` ships revealed by resolution; 0 when idle.
#[must_use]
pub fn playback_ms(events: &[Event], revealed_purchases: u64) -> u64 {
    let per_move = MOTION_MS_PER_MOVE + MOTION_MS_WINDUP + MOTION_MS_PRE_JUMP + MOTION_MS_ARRIVAL;
    let animated: u64 = events
        .iter()
        .map(|event| match event {
            Event::ShipMoved { .. } => per_move,
            Event::ShipDestroyed { .. } => MOTION_MS_PER_DESTROY,
            Event::PlanetCaptured { .. } => MOTION_MS_PER_CAPTURE,
            Event::ShipRespawned { .. } => MOTION_MS_PER_REGEN,
            Event::ShipRespawning { planet: Some(_), .. } => MOTION_MS_PER_WAITING,
            Event::ComebackGained { ship: Some(_), .. } => MOTION_MS_PER_COMEBACK,
            _ => 0,
        })
        .sum::<u64>()
        + revealed_purchases * MOTION_MS_PER_PURCHASE;
    if animated == 0 { 0 } else { animated + MOTION_PAD_MS }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn idle_batches_need_no_playback() {
        assert_eq!(playback_ms(&[Event::CampaignStarted], 0), 0);
    }

    #[test]
    fn a_comeback_plays_its_own_beat_only_off_a_respawn() {
        let alone = Event::ComebackGained { side: gc_content::Side::A, ship: Some(gc_domain::ShipId::new(1)) };
        let on_respawn = Event::ComebackGained { side: gc_content::Side::A, ship: None };
        assert_eq!(playback_ms(&[alone], 0), MOTION_MS_PER_COMEBACK + MOTION_PAD_MS);
        assert_eq!(playback_ms(&[on_respawn], 0), 0);
    }

    #[test]
    fn purchases_alone_get_the_pad() {
        assert_eq!(playback_ms(&[], 2), 2 * MOTION_MS_PER_PURCHASE + MOTION_PAD_MS);
    }
}
