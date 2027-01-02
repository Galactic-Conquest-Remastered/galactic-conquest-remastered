//! What the AI opponent remembers about its invasion targets between turns.

use std::collections::BTreeMap;

use gc_content::PlanetId;
use serde::{Deserialize, Serialize};

use crate::ids::ShipId;

/// One AI side's invasion memory. It is saved with the campaign and never shown to players.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hunt {
    /// Seeds the target draws; set before the first one.
    pub seed: Option<u64>,
    /// Targets drawn so far.
    pub draws: u32,
    /// The world each ship is heading for.
    pub targets: BTreeMap<ShipId, PlanetId>,
    /// The draw number that last chose or attacked each world.
    pub chosen: BTreeMap<PlanetId, u32>,
}
