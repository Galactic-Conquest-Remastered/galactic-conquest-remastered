//! Kit rules outside any faction: on-rails objective vehicles and shared map vehicles.

use serde::Deserialize;

/// The shipped kit rules.
const SHIPPED: &str = include_str!("../data/kits.json");

/// Kits the reinforcement limits treat specially.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KitRules {
    /// On-rails objective vehicles (Walker Assault AT-ATs): never counted or locked.
    pub rail_vehicle_kits: Vec<String>,
    /// Map vehicles no single faction owns: always locked at zero.
    pub shared_locked_vehicle_kits: Vec<String>,
}

impl KitRules {
    /// The shipped kit rules.
    ///
    /// # Panics
    /// Panics when the embedded file is invalid, which a unit test rules out.
    #[must_use]
    pub fn shipped() -> Self {
        serde_json::from_str(SHIPPED).expect("shipped kits.json is valid")
    }

    /// True for an on-rails vehicle kit (case-insensitive).
    #[must_use]
    pub fn is_rail(&self, kit: &str) -> bool {
        self.rail_vehicle_kits.iter().any(|rail| rail.eq_ignore_ascii_case(kit))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rail_kits_match_case_insensitively() {
        let rules = KitRules::shipped();
        assert!(rules.is_rail("Gameplay/Kits/Vehicle/ATAT_Objective/Kit_Vehicle_ATAT_Objective"));
        assert!(!rules.is_rail("gameplay/kits/vehicle/atrt/kit_vehicle_atrt"));
    }
}
