//! Applies a faction matchup to a galaxy: per-pair owners, capitals, fleet starts, and scoped bonuses.

use std::collections::{BTreeMap, HashMap, HashSet};

use super::{CapitalOverride, Galaxy, MatchupOverride};
use crate::slug::Slug;
use crate::{PerSide, Side};

/// The faction pairs that are an "era": the matchup a faction's capital is configured in.
///
/// A faction's capital configured there is inherited by every other matchup that leaves its capital unset.
/// Keep in step with `ERA_MATCHUPS` in `client/src/shared/galaxy/matchupControl.ts`.
pub const ERA_MATCHUPS: [(&str, &str); 3] = [
    ("rebel-alliance", "galactic-empire"),
    ("galactic-republic", "separatist-alliance"),
    ("resistance", "first-order"),
];

/// The era pair `faction` belongs to, if any.
fn era_of(faction: &str) -> Option<(&'static str, &'static str)> {
    ERA_MATCHUPS.iter().copied().find(|(x, y)| *x == faction || *y == faction)
}

/// The override stored for a faction pair under either key order; the flag is true when only `b@a` exists.
fn find_override<'a>(
    matchups: &'a BTreeMap<String, MatchupOverride>,
    a: &str,
    b: &str,
) -> Option<(&'a str, &'a MatchupOverride, bool)> {
    if let Some((key, found)) = matchups.get_key_value(&format!("{a}@{b}")) {
        return Some((key, found, false));
    }
    matchups.get_key_value(&format!("{b}@{a}")).map(|(key, found)| (key.as_str(), found, true))
}

/// The planet an era matchup configures as `faction`'s capital, if any.
fn era_capital<'a>(matchups: &'a BTreeMap<String, MatchupOverride>, faction: &str) -> Option<&'a str> {
    let (x, y) = era_of(faction)?;
    let (key, found, _) = find_override(matchups, x, y)?;
    let (first, second) = key.split_once('@')?;
    found
        .planets
        .iter()
        .find(|(_, row)| {
            row.capital.and_then(CapitalOverride::side).is_some_and(|side| {
                (if side == Side::A { first } else { second }) == faction
            })
        })
        .map(|(id, _)| id.as_str())
}

/// Swaps a side when the override is mirrored.
fn mirrored(side: Option<Side>, mirror: bool) -> Option<Side> {
    if mirror { side.map(Side::opponent) } else { side }
}

/// Owner and capital of every planet, in planet order, for one pair of playing factions.
pub(super) struct Control {
    /// `(owner, capital)` per planet.
    pub rows: Vec<(Option<Side>, Option<Side>)>,
    /// Sides whose capital came from their era matchup rather than this matchup or the base map.
    pub inherited: Vec<Side>,
}

/// Resolves who owns each planet and which planets are capitals when factions `a` and `b` play the map.
///
/// A side's capital is, in order: the capital its own matchup override sets (replacing the base map's); else the
/// capital its faction has in its era matchup (unless that matchup is the one playing); else the base map's capital. A capital is
/// always owned by its side, so an inherited capital takes its planet. Mirrors `resolveMatchupControl` in
/// `client/src/shared/galaxy/matchupControl.ts`.
pub(super) fn resolve_control(galaxy: &Galaxy, a: &str, b: &str) -> Control {
    let found = find_override(&galaxy.matchups, a, b);
    let mirror = found.is_some_and(|(_, _, mirror)| mirror);
    let mut rows = Vec::with_capacity(galaxy.planets.len());
    let mut explicit: HashSet<Side> = HashSet::new();
    let mut explicit_planets: HashSet<usize> = HashSet::new();
    let mut pinned: HashMap<usize, Option<Side>> = HashMap::new();
    let mut cleared: HashSet<usize> = HashSet::new();
    for (index, planet) in galaxy.planets.iter().enumerate() {
        let row = found.and_then(|(_, over, _)| over.planets.get(planet.id.as_str()));
        let owner = match row.and_then(|row| row.owner) {
            Some(owner) => {
                let owner = mirrored(owner.side(), mirror);
                pinned.insert(index, owner);
                owner
            }
            None => mirrored(planet.owner, mirror),
        };
        let capital = match row.and_then(|row| row.capital) {
            Some(CapitalOverride::Cleared) => {
                cleared.insert(index);
                None
            }
            Some(CapitalOverride::Side(side)) => {
                let side = mirrored(Some(side), mirror);
                explicit.extend(side);
                explicit_planets.insert(index);
                side
            }
            None => mirrored(planet.capital, mirror),
        };
        rows.push((owner, capital.filter(|capital| Some(*capital) == owner)));
    }

    // A capital this matchup sets replaces the base map's capital for that side.
    for (index, row) in rows.iter_mut().enumerate() {
        if row.1.is_some_and(|side| explicit.contains(&side)) && !explicit_planets.contains(&index) {
            row.1 = None;
        }
    }

    let names = [(Side::A, a), (Side::B, b)];
    let mut inherited = Vec::new();
    for (side, faction) in names {
        let Some((x, y)) = era_of(faction) else { continue };
        let era_is_playing = [x, y].iter().all(|era_faction| *era_faction == a || *era_faction == b);
        if explicit.contains(&side) || era_is_playing {
            continue;
        }
        let Some(id) = era_capital(&galaxy.matchups, faction) else { continue };
        let Some(index) = galaxy.planets.iter().position(|planet| planet.id.as_str() == id) else { continue };
        let blocked = cleared.contains(&index)
            || rows[index].1 == Some(side.opponent())
            || pinned.get(&index).is_some_and(|owner| *owner != Some(side));
        if blocked {
            continue;
        }
        for row in &mut rows {
            if row.1 == Some(side) {
                row.1 = None;
            }
        }
        rows[index] = (Some(side), Some(side));
        inherited.push(side);
    }
    Control { rows, inherited }
}

impl Galaxy {
    /// The galaxy as played by `factions`: out-of-match bonuses dropped and the matchup override baked in.
    ///
    /// An override keyed `<b>@<a>` (the reverse of the playing order) mirrors the whole map, so the
    /// override's slot `a` is the faction it named first. A capital a faction has in its era matchup
    /// carries over to every matchup that sets none of its own (see [`resolve_control`]).
    #[must_use]
    pub fn for_matchup(&self, factions: &PerSide<Slug>) -> Galaxy {
        let mut resolved = self.clone();
        for planet in &mut resolved.planets {
            planet.bonuses.retain(|bonus| bonus.in_match(factions));
        }
        let (a, b) = (factions[Side::A].as_str(), factions[Side::B].as_str());
        let control = resolve_control(self, a, b);
        for (planet, (owner, capital)) in resolved.planets.iter_mut().zip(control.rows) {
            planet.owner = owner;
            planet.capital = capital;
        }
        if let Some((_, override_, mirror)) = find_override(&self.matchups, a, b) {
            resolved.fleet_start = resolved_fleet_start(&resolved, override_, mirror);
        }
        resolved
    }

    /// True when both sides have a capital once `factions` play the map.
    #[must_use]
    pub fn supports_capitals_for(&self, factions: &PerSide<Slug>) -> bool {
        self.for_matchup(factions).supports_capitals()
    }
}

/// Fleet starts after the override, mirrored with the rest of the map.
fn resolved_fleet_start(galaxy: &Galaxy, override_: &MatchupOverride, mirror: bool) -> PerSide<super::PlanetId> {
    let base = if mirror { galaxy.fleet_start.clone().swapped() } else { galaxy.fleet_start.clone() };
    let Some(start) = &override_.fleet_start else { return base };
    let (first, second) = if mirror { (&start.b, &start.a) } else { (&start.a, &start.b) };
    PerSide::new(
        first.clone().unwrap_or_else(|| base[Side::A].clone()),
        second.clone().unwrap_or_else(|| base[Side::B].clone()),
    )
}

/// The pair of faction ids a matchup key names, when it is well formed.
fn key_factions(key: &str) -> Option<(&str, &str)> {
    key.split_once('@').filter(|(a, b)| !a.is_empty() && !b.is_empty() && !b.contains('@'))
}

/// `(owner, capital)` per planet when the key's own factions play, plus the sides whose capital was inherited.
/// An override whose key is malformed resolves as the base map.
pub(super) fn effective_rows(galaxy: &Galaxy, key: &str) -> Control {
    let (a, b) = key_factions(key).unwrap_or(("", ""));
    resolve_control(galaxy, a, b)
}
