//! Galaxy definitions: planets, hyperlanes, starting fleets, and per-matchup overrides.

mod matchup;
mod native;
mod parse;
mod rules;

use std::collections::{BTreeMap, VecDeque};
use std::fmt;

use serde::{Deserialize, Serialize};

use crate::battle_link::BattleLink;
use crate::bonus::{Bonus, has_shipyard};
use crate::map_catalog::MapMode;
use crate::native_worlds::Era;
use crate::slug::Slug;
use crate::{PerSide, Side};

pub(crate) use matchup::ERA_MATCHUPS;
pub use parse::parse_galaxy;

/// Minimum distance on the x/z plane between two planet centers, so worlds never overlap on the map.
pub const MIN_PLANET_SEPARATION: f64 = 0.5;

/// A planet id from a galaxy file (any non-empty text).
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(transparent)]
pub struct PlanetId(String);

impl PlanetId {
    /// Wraps a planet id; callers guarantee it is non-empty.
    #[must_use]
    pub fn new(id: impl Into<String>) -> Self {
        Self(id.into())
    }

    /// The id text.
    #[must_use]
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for PlanetId {
    /// Renders the id text.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::borrow::Borrow<str> for PlanetId {
    /// Lets maps keyed by `PlanetId` be looked up by `&str`.
    fn borrow(&self) -> &str {
        &self.0
    }
}

/// The shader and sprite family the client draws a planet with.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Look {
    /// Sand and dunes.
    Desert,
    /// Frozen.
    Ice,
    /// Temperate forest.
    Forest,
    /// Water world.
    Ocean,
    /// Molten.
    Lava,
    /// Planet-wide city.
    City,
    /// Gas giant.
    Gas,
    /// Barren rock.
    Rock,
    /// Dense jungle.
    Jungle,
}

impl Look {
    /// Every look in declaration order.
    pub const ALL: [Look; 9] =
        [Look::Desert, Look::Ice, Look::Forest, Look::Ocean, Look::Lava, Look::City, Look::Gas, Look::Rock, Look::Jungle];
}

/// Where and how the client draws a planet on the 3D map.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Layout {
    /// Galactic x position.
    pub x: f64,
    /// Galactic z position.
    pub z: f64,
    /// Optional height above the plane.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    /// Drawn radius.
    pub radius: f64,
    /// Shader family; worlds only. A waypoint has no world type, so it never carries one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub look: Option<Look>,
    /// One-line description shown on the planet card; may be empty on a waypoint.
    #[serde(default)]
    pub blurb: String,
    /// Shader seed, 0 to 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seed: Option<f64>,
    /// Surface relief, 0 to 0.6.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relief: Option<f64>,
    /// How much erosion channels and ridges tint the land color, 0 to 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub erosion_color: Option<f64>,
    /// Cloud cover, 0 to 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub clouds: Option<f64>,
    /// City lights, 0 to 3.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lights: Option<f64>,
    /// Axial tilt in radians, -1.6 to 1.6.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tilt: Option<f64>,
}

/// The match a planet plays in `era` instead of one of its own matches, when cross-era battles are off and that
/// match is not playable there.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EraFallback {
    /// The era it covers.
    pub era: Era,
    /// The planet match it stands in for.
    #[serde(rename = "match")]
    pub backs: MapMode,
    /// The match played instead.
    pub battle: MapMode,
}

/// One planet, station, or waypoint in a galaxy.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Planet {
    id: PlanetId,
    name: String,
    capturable: bool,
    owner: Option<Side>,
    win_multiplier: f64,
    loss_multiplier: f64,
    bonuses: Vec<Bonus>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    capital: Option<Side>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    hero: Option<String>,
    layout: Layout,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    battle: Option<BattleLink>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    fallback_battle: Option<MapMode>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    era_fallbacks: Vec<EraFallback>,
}

impl Planet {
    /// Planet id.
    #[must_use]
    pub fn id(&self) -> &PlanetId {
        &self.id
    }

    /// Display name.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// False for hyperlane waypoints that can never be owned.
    #[must_use]
    pub fn capturable(&self) -> bool {
        self.capturable
    }

    /// Starting owner, or `None` for a neutral world.
    #[must_use]
    pub fn owner(&self) -> Option<Side> {
        self.owner
    }

    /// Multiplier on the winner's ground-battle payout here.
    #[must_use]
    pub fn win_multiplier(&self) -> f64 {
        self.win_multiplier
    }

    /// Multiplier on the loser's ground-battle payout here.
    #[must_use]
    pub fn loss_multiplier(&self) -> f64 {
        self.loss_multiplier
    }

    /// Bonus rows granted to the owner.
    #[must_use]
    pub fn bonuses(&self) -> &[Bonus] {
        &self.bonuses
    }

    /// The side whose capital this is, if any.
    #[must_use]
    pub fn capital(&self) -> Option<Side> {
        self.capital
    }

    /// True when ships can be bought here by `faction`: a world with a shipyard bonus that covers it.
    /// Being a capital does not make a world a shipyard.
    #[must_use]
    pub fn builds_ships_for(&self, faction: &str) -> bool {
        has_shipyard(&self.bonuses, faction)
    }

    /// Optional hero hint for the planet card.
    #[must_use]
    pub fn hero(&self) -> Option<&str> {
        self.hero.as_deref()
    }

    /// Map drawing layout.
    #[must_use]
    pub fn layout(&self) -> &Layout {
        &self.layout
    }

    /// The ground battle played here; present on every capturable planet.
    #[must_use]
    pub fn battle(&self) -> Option<&BattleLink> {
        self.battle.as_ref()
    }

    /// Battle used when every option of `battle` is unsupported by the active EraLock.
    #[must_use]
    pub fn fallback_battle(&self) -> Option<&MapMode> {
        self.fallback_battle.as_ref()
    }

    /// The matches that stand in for this planet's own on native maps.
    #[must_use]
    pub fn era_fallbacks(&self) -> &[EraFallback] {
        &self.era_fallbacks
    }
}

/// The owner a matchup gives a planet: neutral (`null` in files) or one side.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "Option<Side>", into = "Option<Side>")]
pub enum OwnerOverride {
    /// No owner.
    Neutral,
    /// Owned by this side.
    Side(Side),
}

impl OwnerOverride {
    /// The owning side, or `None` when neutral.
    #[must_use]
    pub fn side(self) -> Option<Side> {
        match self {
            OwnerOverride::Neutral => None,
            OwnerOverride::Side(side) => Some(side),
        }
    }
}

impl From<Option<Side>> for OwnerOverride {
    /// `null` becomes neutral.
    fn from(side: Option<Side>) -> Self {
        side.map_or(OwnerOverride::Neutral, OwnerOverride::Side)
    }
}

impl From<OwnerOverride> for Option<Side> {
    /// Neutral becomes `null`.
    fn from(owner: OwnerOverride) -> Self {
        owner.side()
    }
}

/// The capital a matchup gives a planet: no capital (`null` in files) or the capital of one side.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(from = "Option<Side>", into = "Option<Side>")]
pub enum CapitalOverride {
    /// Not a capital in this matchup, even if the base map or an era matchup says otherwise.
    Cleared,
    /// The capital of this side.
    Side(Side),
}

impl CapitalOverride {
    /// The side whose capital this is, or `None` when cleared.
    #[must_use]
    pub fn side(self) -> Option<Side> {
        match self {
            CapitalOverride::Cleared => None,
            CapitalOverride::Side(side) => Some(side),
        }
    }
}

impl From<Option<Side>> for CapitalOverride {
    /// `null` clears the capital.
    fn from(side: Option<Side>) -> Self {
        side.map_or(CapitalOverride::Cleared, CapitalOverride::Side)
    }
}

impl From<CapitalOverride> for Option<Side> {
    /// A cleared capital becomes `null`.
    fn from(capital: CapitalOverride) -> Self {
        capital.side()
    }
}

/// Ownership or capital change one matchup makes to one planet.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct PlanetOverride {
    /// New owner; absent keeps the base owner, `null` makes the planet neutral.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "present")]
    pub owner: Option<OwnerOverride>,
    /// New capital side; absent leaves the capital to the era matchup or base map, `null` clears it.
    #[serde(default, skip_serializing_if = "Option::is_none", deserialize_with = "present")]
    pub capital: Option<CapitalOverride>,
}

/// Fleet start planets one matchup changes; omitted sides keep the base start.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct FleetStartOverride {
    /// Start for side `a`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub a: Option<PlanetId>,
    /// Start for side `b`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub b: Option<PlanetId>,
}

/// Overrides applied when the faction pair named by its `factionA@factionB` key plays the galaxy.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MatchupOverride {
    /// Per-planet ownership and capital changes.
    #[serde(default)]
    pub planets: BTreeMap<PlanetId, PlanetOverride>,
    /// Starting fleet planet changes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fleet_start: Option<FleetStartOverride>,
}

/// A validated galaxy: every reference resolves and every planet is reachable.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Galaxy {
    id: Slug,
    name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    planet_scale: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    camera_zoom: Option<f64>,
    planets: Vec<Planet>,
    lanes: Vec<(PlanetId, PlanetId)>,
    fleet_start: PerSide<PlanetId>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    matchups: BTreeMap<String, MatchupOverride>,
    space_battle: BattleLink,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    fallback_battle: Option<MapMode>,
}

impl Galaxy {
    /// Galaxy id (matches its file stem).
    #[must_use]
    pub fn id(&self) -> &Slug {
        &self.id
    }

    /// Display name.
    #[must_use]
    pub fn name(&self) -> &str {
        &self.name
    }

    /// Optional description.
    #[must_use]
    pub fn description(&self) -> Option<&str> {
        self.description.as_deref()
    }

    /// Every planet in file order.
    #[must_use]
    pub fn planets(&self) -> &[Planet] {
        &self.planets
    }

    /// Hyperlane edges in file order.
    #[must_use]
    pub fn lanes(&self) -> &[(PlanetId, PlanetId)] {
        &self.lanes
    }

    /// Where each side's first ship starts.
    #[must_use]
    pub fn fleet_start(&self) -> &PerSide<PlanetId> {
        &self.fleet_start
    }

    /// The battle used for ship-versus-ship orbit fights when a planet gives none.
    #[must_use]
    pub fn space_battle(&self) -> &BattleLink {
        &self.space_battle
    }

    /// The galaxy-wide fallback battle.
    #[must_use]
    pub fn fallback_battle(&self) -> Option<&MapMode> {
        self.fallback_battle.as_ref()
    }

    /// Looks up a planet by id.
    #[must_use]
    pub fn planet(&self, id: &str) -> Option<&Planet> {
        self.planets.iter().find(|planet| planet.id.as_str() == id)
    }

    /// Planet ids one hyperlane away from `id`.
    #[must_use]
    pub fn neighbors(&self, id: &str) -> Vec<&PlanetId> {
        self.lanes
            .iter()
            .filter_map(|(a, b)| match (a.as_str() == id, b.as_str() == id) {
                (true, _) => Some(b),
                (_, true) => Some(a),
                _ => None,
            })
            .collect()
    }

    /// Hyperlane jumps from `id` to every planet it can reach, `id` itself at 0.
    #[must_use]
    pub fn jumps_from(&self, id: &str) -> BTreeMap<&str, u32> {
        let mut jumps = BTreeMap::new();
        let Some(start) = self.planet(id) else { return jumps };
        jumps.insert(start.id.as_str(), 0);
        let mut queue = VecDeque::from([(start.id.as_str(), 0)]);
        while let Some((at, distance)) = queue.pop_front() {
            for next in self.neighbors(at) {
                if !jumps.contains_key(next.as_str()) {
                    jumps.insert(next.as_str(), distance + 1);
                    queue.push_back((next.as_str(), distance + 1));
                }
            }
        }
        jumps
    }

    /// True when a hyperlane joins `a` and `b`.
    #[must_use]
    pub fn adjacent(&self, a: &str, b: &str) -> bool {
        self.neighbors(a).iter().any(|id| id.as_str() == b)
    }

    /// The capital planet of `side`, if the galaxy defines one.
    #[must_use]
    pub fn capital_of(&self, side: Side) -> Option<&Planet> {
        self.planets.iter().find(|planet| planet.capital == Some(side))
    }

    /// True when both sides have a capital, so the `capital` win condition is playable.
    #[must_use]
    pub fn supports_capitals(&self) -> bool {
        Side::BOTH.iter().all(|side| self.capital_of(*side).is_some())
    }
}

/// Reads a present override field, including `null`, as `Some(..)`; an absent field uses the default.
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(deserializer: D) -> Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

#[cfg(test)]
mod tests;
