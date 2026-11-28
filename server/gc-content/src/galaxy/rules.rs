//! Cross-field galaxy rules: references resolve, the lane graph connects, and ownership is consistent.

use std::collections::{HashMap, HashSet, VecDeque};

use super::{Galaxy, MIN_PLANET_SEPARATION, MatchupOverride, Planet, matchup};
use crate::issue::Issue;
use crate::Side;

/// Runs every cross-field rule and returns the issues found.
pub(super) fn check(galaxy: &Galaxy, file_stem: Option<&str>) -> Vec<Issue> {
    let mut issues = Vec::new();
    if let Some(stem) = file_stem.filter(|stem| *stem != galaxy.id.as_str()) {
        issues.push(Issue::new("id", format!("Galaxy id \"{}\" must match file stem \"{stem}\"", galaxy.id)));
    }
    let ids = check_unique_planets(galaxy, &mut issues);
    check_lanes(galaxy, &ids, &mut issues);
    check_connected(galaxy, &ids, &mut issues);
    check_capture_rules(&galaxy.planets, &mut issues);
    check_ownership(&galaxy.planets, &mut issues);
    check_fleet_start(galaxy, &ids, &mut issues);
    for (key, override_) in &galaxy.matchups {
        check_matchup(galaxy, key, override_, &ids, &mut issues);
    }
    check_separation(&galaxy.planets, &mut issues);
    issues
}

/// Reports duplicate planet ids and returns the set of ids.
fn check_unique_planets<'a>(galaxy: &'a Galaxy, issues: &mut Vec<Issue>) -> HashSet<&'a str> {
    let mut ids = HashSet::new();
    for (index, planet) in galaxy.planets.iter().enumerate() {
        if !ids.insert(planet.id.as_str()) {
            issues.push(Issue::new(format!("planets.{index}.id"), format!("Duplicate planet id \"{}\"", planet.id)));
        }
    }
    ids
}

/// Reports self-loops, unknown endpoints, and duplicate lanes.
fn check_lanes(galaxy: &Galaxy, ids: &HashSet<&str>, issues: &mut Vec<Issue>) {
    let mut edges = HashSet::new();
    for (index, (a, b)) in galaxy.lanes.iter().enumerate() {
        if a == b {
            issues.push(Issue::new(format!("lanes.{index}"), "Lane cannot connect a planet to itself"));
            continue;
        }
        for (end, id) in [(0, a), (1, b)] {
            if !ids.contains(id.as_str()) {
                issues.push(Issue::new(format!("lanes.{index}.{end}"), format!("Unknown planet \"{id}\" in lane")));
            }
        }
        let key = if a < b { (a, b) } else { (b, a) };
        if !edges.insert(key) {
            issues.push(Issue::new(format!("lanes.{index}"), format!("Duplicate lane between \"{a}\" and \"{b}\"")));
        }
    }
}

/// Reports a lane graph that does not reach every planet from the first one.
fn check_connected(galaxy: &Galaxy, ids: &HashSet<&str>, issues: &mut Vec<Issue>) {
    let Some(start) = galaxy.planets.first() else { return };
    let mut neighbors: HashMap<&str, Vec<&str>> = HashMap::new();
    for (a, b) in &galaxy.lanes {
        neighbors.entry(a.as_str()).or_default().push(b.as_str());
        neighbors.entry(b.as_str()).or_default().push(a.as_str());
    }
    let mut seen = HashSet::from([start.id.as_str()]);
    let mut queue = VecDeque::from([start.id.as_str()]);
    while let Some(current) = queue.pop_front() {
        for next in neighbors.get(current).into_iter().flatten() {
            if seen.insert(next) {
                queue.push_back(next);
            }
        }
    }
    if seen.intersection(ids).count() != ids.len() {
        issues.push(Issue::new("lanes", "Lane graph must connect every planet"));
    }
}

/// Waypoints carry no owner, bonus, multiplier, battle, or capital; capturable planets need a battle.
fn check_capture_rules(planets: &[Planet], issues: &mut Vec<Issue>) {
    for (index, planet) in planets.iter().enumerate() {
        let path = |field: &str| format!("planets.{index}.{field}");
        if planet.capturable {
            if planet.battle.is_none() {
                issues.push(Issue::new(path("battle"), format!("Capturable site \"{}\" requires a battle link", planet.id)));
            }
            continue;
        }
        let forbidden = [
            ("owner", planet.owner.is_some(), "have an owner"),
            ("bonuses", !planet.bonuses.is_empty(), "have bonuses"),
            ("winMultiplier", planet.win_multiplier != 0.0, "have a win multiplier"),
            ("lossMultiplier", planet.loss_multiplier != 0.0, "have a loss multiplier"),
            ("battle", planet.battle.is_some(), "have a battle"),
            ("fallbackBattle", planet.fallback_battle.is_some(), "have a fallbackBattle"),
            ("capital", planet.capital.is_some(), "be a capital"),
        ];
        for (field, present, what) in forbidden {
            if present {
                issues.push(Issue::new(path(field), format!("Non-capturable site \"{}\" cannot {what}", planet.id)));
            }
        }
    }
}

/// Each side owns a planet; capitals, when used, are exactly one per side and owned by that side.
fn check_ownership(planets: &[Planet], issues: &mut Vec<Issue>) {
    for side in Side::BOTH {
        if !planets.iter().any(|planet| planet.owner == Some(side)) {
            issues.push(Issue::new("planets", format!("Side {side} must own at least one planet")));
        }
    }
    if planets.iter().all(|planet| planet.capital.is_none()) {
        return;
    }
    for side in Side::BOTH {
        let capitals: Vec<&Planet> = planets.iter().filter(|planet| planet.capital == Some(side)).collect();
        if capitals.len() != 1 {
            issues.push(Issue::new(
                "planets",
                format!("Exactly one side {side} capital planet is required when capitals are used"),
            ));
        }
        if let Some(capital) = capitals.first().filter(|capital| capital.owner != Some(side)) {
            issues.push(Issue::new("planets", format!("Side {side} capital \"{}\" must be owned by {side}", capital.id)));
        }
    }
}

/// Both fleet starts name real planets.
fn check_fleet_start(galaxy: &Galaxy, ids: &HashSet<&str>, issues: &mut Vec<Issue>) {
    for (side, start) in galaxy.fleet_start.iter() {
        if !ids.contains(start.as_str()) {
            issues.push(Issue::new(
                format!("fleetStart.{side}"),
                format!("fleetStart.{side} references unknown planet \"{start}\""),
            ));
        }
    }
}

/// One matchup override names two distinct factions, real planets, and leaves ownership consistent.
fn check_matchup(galaxy: &Galaxy, key: &str, override_: &MatchupOverride, ids: &HashSet<&str>, issues: &mut Vec<Issue>) {
    let base = format!("matchups.{key}");
    let factions: Vec<&str> = key.split('@').collect();
    let well_formed = factions.len() == 2 && factions.iter().all(|f| !f.is_empty() && !f.contains('/'));
    if !well_formed {
        issues.push(Issue::new(&base, "Matchup override keys must follow <factionA>@<factionB>"));
    } else if factions[0] == factions[1] {
        issues.push(Issue::new(&base, format!("Matchup key \"{key}\" must specify two distinct factions")));
    }
    for planet in override_.planets.keys().filter(|id| !ids.contains(id.as_str())) {
        issues.push(Issue::new(
            format!("{base}.planets.{planet}"),
            format!("Matchup \"{key}\" references unknown planet \"{planet}\""),
        ));
    }
    if let Some(start) = &override_.fleet_start {
        for (side, id) in [(Side::A, &start.a), (Side::B, &start.b)] {
            if let Some(id) = id.as_ref().filter(|id| !ids.contains(id.as_str())) {
                issues.push(Issue::new(
                    format!("{base}.fleetStart.{side}"),
                    format!("Matchup \"{key}\" fleetStart.{side} references unknown planet \"{id}\""),
                ));
            }
        }
    }
    let control = matchup::effective_rows(galaxy, key);
    check_matchup_ownership(&control.rows, &control.inherited, key, &base, issues);
}

/// The planets a matchup produces still give each side a planet and a valid capital.
///
/// Capitals that only came from an era matchup are not this matchup's to complete: the other side may have none.
fn check_matchup_ownership(
    rows: &[(Option<Side>, Option<Side>)],
    inherited: &[Side],
    key: &str,
    base: &str,
    issues: &mut Vec<Issue>,
) {
    let path = format!("{base}.planets");
    for (side, label) in [(Side::A, "A"), (Side::B, "B")] {
        if !rows.iter().any(|(owner, _)| *owner == Some(side)) {
            issues.push(Issue::new(&path, format!("Matchup \"{key}\" must leave Faction {label} owning at least one planet")));
        }
    }
    let only_inherited = Side::BOTH
        .iter()
        .all(|side| inherited.contains(side) || !rows.iter().any(|(_, capital)| *capital == Some(*side)));
    if only_inherited {
        return;
    }
    for (side, label) in [(Side::A, "A"), (Side::B, "B")] {
        let capitals: Vec<_> = rows.iter().filter(|(_, capital)| *capital == Some(side)).collect();
        if capitals.len() != 1 || capitals[0].0 != Some(side) {
            issues.push(Issue::new(
                &path,
                format!("Matchup \"{key}\" requires exactly one Faction {label} capital owned by {}", side.letter()),
            ));
        }
    }
}

/// Planets closer than [`MIN_PLANET_SEPARATION`] on the x/z plane overlap on the map.
fn check_separation(planets: &[Planet], issues: &mut Vec<Issue>) {
    for (i, a) in planets.iter().enumerate() {
        for (j, b) in planets.iter().enumerate().skip(i + 1) {
            let distance = (a.layout.x - b.layout.x).hypot(a.layout.z - b.layout.z);
            if distance < MIN_PLANET_SEPARATION {
                issues.push(Issue::new(
                    format!("planets.{j}.layout"),
                    format!("Planets \"{}\" and \"{}\" are too close ({distance:.3} < {MIN_PLANET_SEPARATION})", a.id, b.id),
                ));
            }
        }
    }
}
