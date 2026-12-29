//! The live board the planner reasons over: owners, visible ships, and treasuries.

use gc_content::{PerSide, Side};
use gc_domain::{CampaignView, ShipId};

use crate::map::Map;

/// Chance the attacker wins a battle. Battles are Battlefront matches the planner cannot foresee, so it assumes even
/// odds; raising it makes the side bolder.
pub(crate) const ATTACK_ODDS: f64 = 0.5;

/// One visible ship and the planet it orbits.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Hull {
    id: ShipId,
    at: usize,
}

impl Hull {
    /// The ship id.
    pub(crate) fn id(self) -> ShipId {
        self.id
    }

    /// The planet it orbits.
    pub(crate) fn at(self) -> usize {
        self.at
    }
}

/// One planned hyperlane jump.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Jump {
    /// The ship.
    pub(crate) ship: ShipId,
    /// Where it starts.
    pub(crate) from: usize,
    /// Where it lands.
    pub(crate) to: usize,
}

/// Owners, ships, and treasuries at one moment, as the planning side may know them.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct State {
    owners: Vec<Option<Side>>,
    fleets: PerSide<Vec<Hull>>,
    credits: PerSide<u64>,
}

impl State {
    /// The board in a commander's view: living ships it may see and both treasuries.
    pub(crate) fn new(view: &CampaignView, map: &Map) -> State {
        let hulls = |side: Side| -> Vec<Hull> {
            view.fleets[side]
                .ships
                .iter()
                .filter(|ship| !ship.destroyed)
                .filter_map(|ship| ship.planet.as_ref().and_then(|id| map.find(id)).map(|at| Hull { id: ship.id, at }))
                .collect()
        };
        State {
            owners: view.planets.iter().map(|planet| planet.owner).collect(),
            fleets: PerSide::from_fn(hulls),
            credits: PerSide::from_fn(|side| view.treasury[side].or(view.treasury[side.opponent()]).map_or(0, |credits| credits.get())),
        }
    }

    /// The owner of a planet.
    pub(crate) fn owner(&self, planet: usize) -> Option<Side> {
        self.owners[planet]
    }

    /// A side's visible ships.
    pub(crate) fn fleet(&self, side: Side) -> &[Hull] {
        &self.fleets[side]
    }

    /// True when a ship of `side` orbits the planet.
    pub(crate) fn ship_at(&self, side: Side, planet: usize) -> bool {
        self.fleets[side].iter().any(|hull| hull.at == planet)
    }

    /// True when any ship orbits the planet.
    pub(crate) fn any_ship_at(&self, planet: usize) -> bool {
        Side::BOTH.iter().any(|side| self.ship_at(*side, planet))
    }

    /// A side's treasury.
    pub(crate) fn credits(&self, side: Side) -> u64 {
        self.credits[side]
    }

    /// Every jump `side` may plan: one lane for one ship, never onto a friendly ship.
    pub(crate) fn jumps(&self, map: &Map, side: Side) -> Vec<Jump> {
        self.fleets[side]
            .iter()
            .flat_map(|hull| map.links(hull.at).iter().map(move |&to| Jump { ship: hull.id, from: hull.at, to }))
            .filter(|jump| !self.ship_at(side, jump.to))
            .collect()
    }

    /// Jumps from `side`'s ships to every planet, fewest first: the side's reach per planet.
    pub(crate) fn reach(&self, map: &Map, side: Side) -> Vec<u32> {
        map.planets()
            .map(|planet| self.fleets[side].iter().map(|hull| map.hops(hull.at, planet)).min().unwrap_or(crate::map::UNREACHABLE))
            .collect()
    }
}

#[cfg(test)]
impl State {
    /// Moves `side`'s only ship to `at` (test arrangement).
    pub(crate) fn place_only_ship(&mut self, side: Side, at: usize) {
        assert_eq!(self.fleets[side].len(), 1, "side {side} has one ship");
        self.fleets[side][0].at = at;
    }

    /// Gives `side` another ship at `at` (test arrangement).
    pub(crate) fn add_ship(&mut self, side: Side, at: usize) {
        let id = ShipId::new(u32::try_from(self.fleets[side].len()).expect("few ships") + 100);
        self.fleets[side].push(Hull { id, at });
    }

    /// Hands a planet to `owner` (test arrangement).
    pub(crate) fn set_owner(&mut self, planet: usize, owner: Option<Side>) {
        self.owners[planet] = owner;
    }
}
