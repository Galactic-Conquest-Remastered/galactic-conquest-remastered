//! The comeback bonus: a side that loses enough battles in a row gets help in battle until it next wins.

use serde::{Deserialize, Serialize};

use crate::ids::ShipId;

/// The upgrade the comeback lifts to its top rung for battle.
pub const COMEBACK_UPGRADE: &str = "gun-tier";
/// The shop category whose every unit the comeback gives one spawn per battle.
pub const COMEBACK_CATEGORY: &str = "heroes";

/// The bonus a side holds, and the map beat that announces it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Comeback {
    /// Battles fought, counting the lost one that gave the bonus.
    pub battle: u32,
    /// The ship the map shows it on; `None` while the side has no ship and waits for its respawn.
    pub ship: Option<ShipId>,
    /// True when the map shows it on the side's respawned ship, in the respawn's banner.
    pub on_respawn: bool,
}

/// A side's battle losses in a row and its comeback bonus.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Streak {
    /// Battles lost in a row, attacks and defences alike.
    pub losses: u32,
    /// The bonus, while it lasts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comeback: Option<Comeback>,
}

impl Streak {
    /// Records a won battle: the streak and any bonus end.
    pub fn won(&mut self) {
        *self = Streak::default();
    }

    /// Records the lost battle numbered `battle`; true when this loss reaches `threshold` (0 is off) and starts the
    /// bonus, which the map shows on `ship`.
    pub fn lost(&mut self, battle: u32, threshold: u32, ship: Option<ShipId>) -> bool {
        self.losses = self.losses.saturating_add(1);
        let starts = threshold > 0 && self.comeback.is_none() && self.losses >= threshold;
        if starts {
            self.comeback = Some(Comeback { battle, ship, on_respawn: false });
        }
        starts
    }

    /// Shows a bonus still waiting for a ship on the side's respawned `ship`; true when it did.
    pub fn respawned(&mut self, ship: ShipId) -> bool {
        match &mut self.comeback {
            Some(comeback) if comeback.ship.is_none() => {
                comeback.ship = Some(ship);
                comeback.on_respawn = true;
                true
            }
            _ => false,
        }
    }

    /// True while the bonus lasts.
    #[must_use]
    pub fn active(&self) -> bool {
        self.comeback.is_some()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_bonus_starts_at_the_threshold_and_ends_on_a_win() {
        let mut streak = Streak::default();
        assert!(!streak.lost(1, 2, Some(ShipId::new(4))));
        assert!(streak.lost(2, 2, Some(ShipId::new(4))));
        assert_eq!(streak.comeback, Some(Comeback { battle: 2, ship: Some(ShipId::new(4)), on_respawn: false }));
        assert!(!streak.lost(3, 2, None), "a bonus already held does not start again");
        assert_eq!(streak.losses, 3);
        streak.won();
        assert_eq!(streak, Streak::default());
    }

    #[test]
    fn a_zero_threshold_never_starts_the_bonus() {
        let mut streak = Streak::default();
        for battle in 1..=5 {
            assert!(!streak.lost(battle, 0, None));
        }
        assert!(!streak.active());
    }

    #[test]
    fn a_bonus_with_no_ship_waits_for_the_respawn() {
        let mut streak = Streak::default();
        assert!(streak.lost(1, 1, None));
        assert!(streak.respawned(ShipId::new(9)));
        assert_eq!(streak.comeback, Some(Comeback { battle: 1, ship: Some(ShipId::new(9)), on_respawn: true }));
        assert!(!streak.respawned(ShipId::new(10)), "a bonus is shown once");
    }
}
