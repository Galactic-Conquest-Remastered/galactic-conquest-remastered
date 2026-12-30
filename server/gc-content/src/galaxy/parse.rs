//! Reads galaxy JSON (plain-English battles allowed) into a validated [`Galaxy`].

use std::collections::BTreeMap;

use serde::Deserialize;
use serde_json::Value;

use super::{EraFallback, Galaxy, Layout, MatchupOverride, Planet, PlanetId, rules};
use crate::battle_link::{BattleLink, join, parse_fixed, parse_link};
use crate::bonus::Bonus;
use crate::issue::Issue;
use crate::map_catalog::{MapCatalog, MapMode};
use crate::native_worlds::Era;
use crate::slug::Slug;
use crate::{PerSide, Side};

/// The only galaxy file schema version.
const SCHEMA_VERSION: u64 = 1;

/// File shape of a `*.galaxy.json` document before battles are resolved.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GalaxyInput {
    schema_version: u64,
    id: String,
    name: String,
    description: Option<String>,
    planet_scale: Option<f64>,
    camera_zoom: Option<f64>,
    planets: Vec<PlanetInput>,
    lanes: Vec<(String, String)>,
    fleet_start: FleetStartInput,
    #[serde(default)]
    matchups: BTreeMap<String, MatchupOverride>,
    space_battle: Value,
    fallback_battle: Option<Value>,
}

/// File shape of `fleetStart`.
#[derive(Deserialize)]
struct FleetStartInput {
    a: String,
    b: String,
}

/// File shape of one planet row.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlanetInput {
    id: String,
    name: String,
    capturable: Option<bool>,
    owner: Option<Side>,
    win_multiplier: Option<f64>,
    loss_multiplier: Option<f64>,
    #[serde(default)]
    bonuses: Vec<Bonus>,
    capital: Option<Side>,
    hero: Option<String>,
    layout: Layout,
    battle: Option<Value>,
    fallback_battle: Option<Value>,
}

/// Parses and validates one galaxy file; `file_stem` must equal the id when given.
///
/// # Errors
/// Returns every issue found: JSON or shape errors, unknown battles, and cross-field rule breaks.
pub fn parse_galaxy(text: &str, file_stem: Option<&str>, catalog: &MapCatalog) -> Result<Galaxy, Vec<Issue>> {
    let raw: Value = serde_json::from_str(text).map_err(|err| vec![Issue::file(err.to_string())])?;
    if uses_legacy_rewards(&raw) {
        return Err(vec![Issue::new(
            "planets.winMultiplier",
            "Galaxy files use winMultiplier and lossMultiplier; battleReward/lossReward were removed",
        )]);
    }
    let input: GalaxyInput = serde_json::from_value(raw).map_err(|err| vec![Issue::file(err.to_string())])?;
    let mut issues = Vec::new();
    let galaxy = build(input, catalog, &mut issues);
    if let Some(galaxy) = &galaxy {
        issues.extend(rules::check(galaxy, file_stem));
    }
    match galaxy {
        Some(galaxy) if issues.is_empty() => Ok(galaxy),
        _ => Err(issues),
    }
}

/// True when any planet still uses the removed `battleReward`/`lossReward` fields.
fn uses_legacy_rewards(raw: &Value) -> bool {
    raw.get("planets").and_then(Value::as_array).is_some_and(|planets| {
        planets.iter().any(|planet| planet.get("battleReward").is_some() || planet.get("lossReward").is_some())
    })
}

/// Converts the input into a galaxy, recording field-level issues; `None` when the id is unusable.
fn build(input: GalaxyInput, catalog: &MapCatalog, issues: &mut Vec<Issue>) -> Option<Galaxy> {
    check_header(&input, issues);
    let planets: Vec<Planet> =
        input.planets.into_iter().enumerate().map(|(index, row)| build_planet(row, index, catalog, issues)).collect();
    let space_battle = collect(parse_link(&input.space_battle, catalog, "spaceBattle"), issues);
    let fallback_battle =
        input.fallback_battle.and_then(|raw| collect(parse_fixed(&raw, catalog, "fallbackBattle"), issues));
    let id = Slug::parse(&input.id).ok();
    if id.is_none() {
        issues.push(Issue::new("id", "Galaxy id must be a kebab-case slug"));
    }
    Some(Galaxy {
        id: id?,
        name: input.name,
        description: input.description,
        planet_scale: input.planet_scale,
        camera_zoom: input.camera_zoom,
        planets,
        lanes: input.lanes.into_iter().map(|(a, b)| (PlanetId::new(a), PlanetId::new(b))).collect(),
        fleet_start: PerSide::new(PlanetId::new(input.fleet_start.a), PlanetId::new(input.fleet_start.b)),
        matchups: input.matchups,
        space_battle: space_battle.unwrap_or(BattleLink::Weighted { options: Vec::new() }),
        fallback_battle,
    })
}

/// Checks the schema version and the galaxy-level value ranges.
fn check_header(input: &GalaxyInput, issues: &mut Vec<Issue>) {
    if input.schema_version != SCHEMA_VERSION {
        issues.push(Issue::new("schemaVersion", format!("Expected schemaVersion {SCHEMA_VERSION}")));
    }
    if input.name.is_empty() {
        issues.push(Issue::new("name", "Galaxy name must not be empty"));
    }
    if input.description.as_deref() == Some("") {
        issues.push(Issue::new("description", "Galaxy description must not be empty"));
    }
    check_range(input.planet_scale, 0.2, 5.0, "planetScale", issues);
    check_range(input.camera_zoom, 10.0, 160.0, "cameraZoom", issues);
    if input.planets.is_empty() {
        issues.push(Issue::new("planets", "A galaxy needs at least one planet"));
    }
    for (index, (a, b)) in input.lanes.iter().enumerate() {
        if a.is_empty() || b.is_empty() {
            issues.push(Issue::new(format!("lanes.{index}"), "Lane planet ids must not be empty"));
        }
    }
}

/// Builds one planet, applying the capturable-dependent multiplier defaults.
fn build_planet(row: PlanetInput, index: usize, catalog: &MapCatalog, issues: &mut Vec<Issue>) -> Planet {
    let path = format!("planets.{index}");
    let capturable = row.capturable.unwrap_or(true);
    let default_multiplier = if capturable { 1.0 } else { 0.0 };
    check_planet_fields(&row, &path, issues);
    let mut era_fallbacks = Vec::new();
    let battle = row.battle.and_then(|mut raw| {
        era_fallbacks = lift_era_fallbacks(&mut raw, catalog, &join(&path, "battle"), issues);
        collect(parse_link(&raw, catalog, &join(&path, "battle")), issues)
    });
    let fallback_battle =
        row.fallback_battle.and_then(|raw| collect(parse_fixed(&raw, catalog, &join(&path, "fallbackBattle")), issues));
    Planet {
        id: PlanetId::new(row.id),
        name: row.name,
        capturable,
        owner: row.owner,
        win_multiplier: row.win_multiplier.unwrap_or(default_multiplier),
        loss_multiplier: row.loss_multiplier.unwrap_or(default_multiplier),
        bonuses: row.bonuses,
        capital: row.capital,
        hero: row.hero,
        layout: Layout { look: if capturable { row.layout.look } else { None }, ..row.layout },
        battle,
        fallback_battle,
        era_fallbacks,
    }
}

/// Takes every `eraFallbacks` block off a plain-English battle (the fixed match or each weighted option), so the
/// battle parsers only see the match itself.
fn lift_era_fallbacks(raw: &mut Value, catalog: &MapCatalog, path: &str, issues: &mut Vec<Issue>) -> Vec<EraFallback> {
    let rows: Vec<(String, &mut Value)> = if raw.get("options").is_some() {
        let options = raw.get_mut("options").and_then(Value::as_array_mut).into_iter().flatten();
        options.enumerate().map(|(index, option)| (join(path, &format!("options.{index}")), option)).collect()
    } else {
        vec![(path.to_owned(), raw)]
    };
    let mut lifted = Vec::new();
    for (at, row) in rows {
        let Some(blocks) = row.as_object_mut().and_then(|object| object.remove("eraFallbacks")) else { continue };
        let Some(backs) = collect(parse_fixed(row, catalog, &at).or_else(|_| resolve_match(row, catalog, &at)), issues) else {
            continue;
        };
        let at = join(&at, "eraFallbacks");
        let Some(blocks) = blocks.as_object() else {
            issues.push(Issue::new(at, "Expected an object keyed by era"));
            continue;
        };
        for (key, value) in blocks {
            let Ok(era) = serde_json::from_value::<Era>(Value::String(key.clone())) else {
                issues.push(Issue::new(join(&at, key), "Era must be ot, prequel or sequel"));
                continue;
            };
            if let Some(battle) = collect(parse_fixed(value, catalog, &join(&at, key)), issues) {
                lifted.push(EraFallback { era, backs: backs.clone(), battle });
            }
        }
    }
    lifted
}

/// The match a weighted option names, leaving its weight aside.
fn resolve_match(row: &Value, catalog: &MapCatalog, path: &str) -> Result<MapMode, Vec<Issue>> {
    let text = |key: &str| row.get(key).and_then(Value::as_str).unwrap_or_default();
    catalog.resolve_or_explain(text("map"), text("gamemode")).map_err(|message| vec![Issue::new(path, message)])
}

/// Checks a planet's own fields: non-empty text, multiplier signs, layout ranges, and bonus rows.
fn check_planet_fields(row: &PlanetInput, path: &str, issues: &mut Vec<Issue>) {
    for (field, empty) in [("id", row.id.is_empty()), ("name", row.name.is_empty()), ("hero", row.hero.as_deref() == Some(""))] {
        if empty {
            issues.push(Issue::new(join(path, field), format!("Planet {field} must not be empty")));
        }
    }
    for (field, value) in [("winMultiplier", row.win_multiplier), ("lossMultiplier", row.loss_multiplier)] {
        if value.is_some_and(|multiplier| multiplier < 0.0) {
            issues.push(Issue::new(join(path, field), format!("Planet {field} must not be negative")));
        }
    }
    check_layout(&row.layout, row.capturable.unwrap_or(true), &join(path, "layout"), issues);
    for (index, bonus) in row.bonuses.iter().enumerate() {
        if let Err(message) = bonus.check() {
            issues.push(Issue::new(format!("{path}.bonuses.{index}"), message));
        }
    }
}

/// Checks the layout's drawing parameters against their allowed ranges; a world also needs a look and a blurb.
fn check_layout(layout: &Layout, capturable: bool, path: &str, issues: &mut Vec<Issue>) {
    if !(layout.radius.is_finite() && layout.radius > 0.0) {
        issues.push(Issue::new(join(path, "radius"), "Planet radius must be positive"));
    }
    if capturable && layout.look.is_none() {
        issues.push(Issue::new(join(path, "look"), "Planet look is required on a capturable world"));
    }
    if capturable && layout.blurb.is_empty() {
        issues.push(Issue::new(join(path, "blurb"), "Planet blurb must not be empty"));
    }
    check_range(layout.seed, 0.0, 1.0, &join(path, "seed"), issues);
    check_range(layout.relief, 0.0, 0.6, &join(path, "relief"), issues);
    check_range(layout.erosion_color, 0.0, 1.0, &join(path, "erosionColor"), issues);
    check_range(layout.clouds, 0.0, 1.0, &join(path, "clouds"), issues);
    check_range(layout.lights, 0.0, 3.0, &join(path, "lights"), issues);
    check_range(layout.tilt, -1.6, 1.6, &join(path, "tilt"), issues);
}

/// Records an issue when an optional value lies outside `min..=max`.
fn check_range(value: Option<f64>, min: f64, max: f64, path: &str, issues: &mut Vec<Issue>) {
    if value.is_some_and(|v| !(min..=max).contains(&v)) {
        issues.push(Issue::new(path, format!("Must be between {min} and {max}")));
    }
}

/// Keeps a parsed value, moving its issues into `issues` on failure.
fn collect<T>(parsed: Result<T, Vec<Issue>>, issues: &mut Vec<Issue>) -> Option<T> {
    match parsed {
        Ok(value) => Some(value),
        Err(found) => {
            issues.extend(found);
            None
        }
    }
}
