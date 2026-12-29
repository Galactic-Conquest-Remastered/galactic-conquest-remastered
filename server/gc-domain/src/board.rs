//! The galaxy board: who owns each planet and where every ship sits.

use std::collections::{BTreeMap, BTreeSet};

use gc_content::{Galaxy, PerSide, PlanetId, Side, has_shipyard};
use rand::RngCore;
use rand::seq::IndexedRandom;
use serde::{Deserialize, Serialize};

use crate::ids::ShipId;

/// One ship.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ship {
    /// Ship id, unique on its side.
    pub id: ShipId,
    /// Planet it orbits; `None` when it could not respawn anywhere.
    pub planet: Option<PlanetId>,
    /// Planned hyperlane jump this turn.
    pub order: Option<PlanetId>,
    /// True when destroyed or stranded this turn.
    pub destroyed_this_turn: bool,
    /// Turn the ship was bought, while that purchase is still news.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub purchased_turn: Option<u32>,
    /// Turn the ship respawned, while that respawn is still news.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regenerated_turn: Option<u32>,
}

/// A lost last ship waiting out its respawn turns. It shows on the map but is no ship yet: nothing can move it,
/// attack it, or be blocked by it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Waiting {
    /// The id it will have, unique on its side.
    pub ship: ShipId,
    /// Where it waits; `None` when no world was free.
    pub planet: Option<PlanetId>,
    /// First turn it is a ship again.
    pub returns_turn: u32,
}

/// One side's ships and its id counter.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Fleet {
    ships: Vec<Ship>,
    next_id: u32,
    /// Turn the side last bought a ship; respawns do not count.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_purchase_turn: Option<u32>,
    /// The lost last ship while it waits to respawn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    waiting: Option<Waiting>,
}

impl Fleet {
    /// A fleet of one ship at `start`.
    #[must_use]
    pub fn starting_at(start: PlanetId) -> Self {
        let first = Ship {
            id: ShipId::new(1),
            planet: Some(start),
            order: None,
            destroyed_this_turn: false,
            purchased_turn: None,
            regenerated_turn: None,
        };
        Self { ships: vec![first], next_id: 2, last_purchase_turn: None, waiting: None }
    }

    /// Ships in id order.
    #[must_use]
    pub fn ships(&self) -> &[Ship] {
        &self.ships
    }

    /// Turn the side last bought a ship, if it ever did; respawns do not count.
    #[must_use]
    pub fn last_purchase_turn(&self) -> Option<u32> {
        self.last_purchase_turn
    }

    /// The ship waiting to respawn, if any.
    #[must_use]
    pub fn waiting(&self) -> Option<&Waiting> {
        self.waiting.as_ref()
    }

    /// Ships that count against the ship cap: those on the board and one waiting to respawn.
    #[must_use]
    pub fn size(&self) -> usize {
        self.ships.len() + usize::from(self.waiting.is_some())
    }

    /// Looks up a ship.
    #[must_use]
    pub fn ship(&self, id: ShipId) -> Option<&Ship> {
        self.ships.iter().find(|ship| ship.id == id)
    }

    /// Looks up a ship for change.
    pub fn ship_mut(&mut self, id: ShipId) -> Option<&mut Ship> {
        self.ships.iter_mut().find(|ship| ship.id == id)
    }

    /// True when a ship other than `except` already has a jump planned.
    #[must_use]
    pub fn other_ship_moving(&self, except: ShipId) -> bool {
        self.ships.iter().any(|ship| ship.id != except && ship.order.is_some())
    }

    /// True when at least one ship is on the board.
    #[must_use]
    pub fn has_ship_on_board(&self) -> bool {
        self.ships.iter().any(|ship| ship.planet.is_some())
    }

    /// Takes the next ship id; ids are never reused.
    fn reserve_id(&mut self) -> ShipId {
        let id = ShipId::new(self.next_id);
        self.next_id += 1;
        id
    }

    /// Adds a ship and returns its new id.
    fn launch(&mut self, mut ship: Ship) -> ShipId {
        let id = self.reserve_id();
        ship.id = id;
        self.ships.push(ship);
        id
    }

    /// Removes a ship; returns true when it existed.
    pub fn remove(&mut self, id: ShipId) -> bool {
        let before = self.ships.len();
        self.ships.retain(|ship| ship.id != id);
        self.ships.len() != before
    }

    /// Clears orders and per-turn flags for a new planning window, keeping last turn's purchase tag.
    pub fn reset_for_turn(&mut self, turn: u32) {
        for ship in &mut self.ships {
            ship.order = None;
            ship.destroyed_this_turn = false;
            ship.purchased_turn = ship.purchased_turn.filter(|bought| turn > 1 && *bought == turn - 1);
            ship.regenerated_turn = ship.regenerated_turn.filter(|regen| turn > 0 && *regen == turn);
        }
    }
}

/// Planet owners, both fleets, and where each side last lost a ship.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Board {
    owners: BTreeMap<PlanetId, Option<Side>>,
    fleets: PerSide<Fleet>,
    #[serde(default)]
    last_losses: PerSide<Option<PlanetId>>,
    /// Planets captured at least once this campaign; only these pay their owner's grants.
    #[serde(default)]
    conquered: BTreeSet<PlanetId>,
}

impl Board {
    /// The starting board of a galaxy: file owners and one ship per side at its start.
    #[must_use]
    pub fn new(galaxy: &Galaxy) -> Self {
        let owners = galaxy.planets().iter().map(|planet| (planet.id().clone(), planet.owner())).collect();
        let fleets = PerSide::from_fn(|side| Fleet::starting_at(galaxy.fleet_start()[side].clone()));
        Self { owners, fleets, last_losses: PerSide::default(), conquered: BTreeSet::new() }
    }

    /// The owner of a planet; `None` for neutral or unknown planets.
    #[must_use]
    pub fn owner(&self, planet: &str) -> Option<Side> {
        self.owners.get(planet).copied().flatten()
    }

    /// Every planet and its owner, in id order.
    pub fn owners(&self) -> impl Iterator<Item = (&PlanetId, Option<Side>)> {
        self.owners.iter().map(|(id, owner)| (id, *owner))
    }

    /// Sets a planet's owner.
    pub fn set_owner(&mut self, planet: &PlanetId, owner: Option<Side>) {
        if let Some(slot) = self.owners.get_mut(planet) {
            *slot = owner;
        }
    }

    /// Records that a planet has been captured, so its grants apply to whoever holds it.
    pub fn mark_conquered(&mut self, planet: &PlanetId) {
        self.conquered.insert(planet.clone());
    }

    /// True when the planet has been captured during this campaign (a starting owner alone does not count).
    #[must_use]
    pub fn was_conquered(&self, planet: &str) -> bool {
        self.conquered.contains(planet)
    }

    /// One side's fleet.
    #[must_use]
    pub fn fleet(&self, side: Side) -> &Fleet {
        &self.fleets[side]
    }

    /// One side's fleet for change.
    pub fn fleet_mut(&mut self, side: Side) -> &mut Fleet {
        &mut self.fleets[side]
    }

    /// Removes a ship destroyed at `at` and remembers where; returns true when it existed.
    pub fn destroy(&mut self, side: Side, ship: ShipId, at: &PlanetId) -> bool {
        if !self.fleets[side].remove(ship) {
            return false;
        }
        self.last_losses[side] = Some(at.clone());
        true
    }

    /// True when a ship of `side` orbits the planet.
    #[must_use]
    pub fn side_ship_at(&self, side: Side, planet: &str) -> bool {
        self.fleets[side].ships.iter().any(|ship| ship.planet.as_ref().is_some_and(|id| id.as_str() == planet))
    }

    /// True when any ship orbits the planet.
    #[must_use]
    pub fn any_ship_at(&self, planet: &str) -> bool {
        Side::BOTH.iter().any(|side| self.side_ship_at(*side, planet))
    }

    /// True when a ship of `side` already plans to jump to the planet.
    #[must_use]
    pub fn friendly_move_incoming(&self, side: Side, planet: &str) -> bool {
        self.fleets[side].ships.iter().any(|ship| ship.order.as_ref().is_some_and(|to| to.as_str() == planet))
    }

    /// True when `side` (playing `faction`) may build a ship here: an owned, capturable shipyard for the
    /// faction that is empty, with no friendly jump incoming. A capital is not a shipyard.
    #[must_use]
    pub fn can_build_at(&self, side: Side, faction: &str, planet: &str, galaxy: &Galaxy) -> bool {
        galaxy.planet(planet).is_some_and(|row| row.capturable() && row.builds_ships_for(faction))
            && self.owner(planet) == Some(side)
            && !self.any_ship_at(planet)
            && !self.friendly_move_incoming(side, planet)
    }

    /// Builds a ship for `side` at `planet`, tagged with the purchase turn, and records the purchase turn.
    pub fn build(&mut self, side: Side, planet: PlanetId, turn: u32) -> ShipId {
        self.fleets[side].last_purchase_turn = Some(turn);
        self.fleets[side].launch(Ship {
            id: ShipId::new(0),
            planet: Some(planet),
            order: None,
            destroyed_this_turn: false,
            purchased_turn: (turn > 0).then_some(turn),
            regenerated_turn: None,
        })
    }

    /// Sets `side`'s lost ship to wait at its respawn site until turn `returns_turn`.
    pub fn hold_respawn(
        &mut self,
        side: Side,
        faction: &str,
        galaxy: &Galaxy,
        rng: &mut dyn RngCore,
        returns_turn: u32,
    ) {
        let planet = self.respawn_site(side, faction, galaxy, rng);
        let ship = self.fleets[side].reserve_id();
        self.fleets[side].waiting = Some(Waiting { ship, planet, returns_turn });
    }

    /// Turns `side`'s waiting ship into a ship on turn `turn`, where it waited or, when that world is taken or
    /// occupied, at the next respawn site. `None` keeps it waiting: nothing waits, or no world is free.
    pub fn return_waiting(
        &mut self,
        side: Side,
        faction: &str,
        galaxy: &Galaxy,
        rng: &mut dyn RngCore,
        turn: u32,
    ) -> Option<(ShipId, PlanetId)> {
        let waiting = self.fleets[side].waiting.clone()?;
        let kept = waiting.planet.filter(|id| self.is_free(side, id));
        let planet = kept.or_else(|| self.respawn_site(side, faction, galaxy, rng))?;
        let fleet = &mut self.fleets[side];
        fleet.waiting = None;
        fleet.ships.push(Ship {
            id: waiting.ship,
            planet: Some(planet.clone()),
            order: None,
            destroyed_this_turn: false,
            purchased_turn: None,
            regenerated_turn: Some(turn),
        });
        fleet.ships.sort_by_key(|ship| ship.id);
        Some((waiting.ship, planet))
    }

    /// Respawns one ship for `side` (playing `faction`): at the free capital or shipyard nearest its last
    /// loss, else a random free owned world, else nowhere.
    pub fn respawn(
        &mut self,
        side: Side,
        faction: &str,
        galaxy: &Galaxy,
        rng: &mut dyn RngCore,
        turn: Option<u32>,
    ) -> (ShipId, Option<PlanetId>) {
        let planet = self.respawn_site(side, faction, galaxy, rng);
        let id = self.fleets[side].launch(Ship {
            id: ShipId::new(0),
            planet: planet.clone(),
            order: None,
            destroyed_this_turn: planet.is_none(),
            purchased_turn: None,
            regenerated_turn: turn,
        });
        (id, planet)
    }

    /// True when `side` owns the planet and no ship orbits it.
    fn is_free(&self, side: Side, planet: &PlanetId) -> bool {
        self.owner(planet.as_str()) == Some(side) && !self.any_ship_at(planet.as_str())
    }

    /// Where a respawned ship appears: the fewest hyperlane jumps from the last loss among the free capital
    /// and free owned shipyards (the capital wins a tie), else a random free owned world.
    fn respawn_site(&self, side: Side, faction: &str, galaxy: &Galaxy, rng: &mut dyn RngCore) -> Option<PlanetId> {
        let free = |id: &PlanetId| self.is_free(side, id);
        let capital = galaxy.capital_of(side).map(gc_content::Planet::id);
        let shipyards = galaxy
            .planets()
            .iter()
            .filter(|planet| has_shipyard(planet.bonuses(), faction))
            .map(gc_content::Planet::id)
            .filter(|id| Some(*id) != capital);
        let sites: Vec<&PlanetId> = capital.into_iter().chain(shipyards).filter(|id| free(id)).collect();
        let jumps = self.last_losses[side].as_ref().map(|at| galaxy.jumps_from(at.as_str())).unwrap_or_default();
        if let Some(site) = sites.into_iter().min_by_key(|id| jumps.get(id.as_str()).copied().unwrap_or(u32::MAX)) {
            return Some(site.clone());
        }
        let owned: Vec<&PlanetId> = galaxy.planets().iter().map(gc_content::Planet::id).filter(|id| free(id)).collect();
        owned.choose(rng).map(|id| (*id).clone())
    }

    /// Starts a new planning window on both fleets.
    pub fn reset_for_turn(&mut self, turn: u32) {
        for side in Side::BOTH {
            self.fleets[side].reset_for_turn(turn);
        }
    }
}
