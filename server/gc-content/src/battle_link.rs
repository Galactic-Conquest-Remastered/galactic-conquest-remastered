//! Battle links: a fixed `(map, mode)` or a weighted roll, parsed from plain-English galaxy input.

use rand::{Rng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::issue::Issue;
use crate::map_catalog::{MapCatalog, MapMode};

/// What battle a planet, orbit, or fallback plays: one fixed pair or a weighted roll.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum BattleLink {
    /// Always the same map and mode.
    Fixed(MapMode),
    /// One option rolled by relative weight.
    Weighted {
        /// Candidates; validated input always has at least one.
        options: Vec<WeightedOption>,
    },
}

/// One weighted candidate in a rolled battle link.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WeightedOption {
    /// The concrete battle.
    #[serde(flatten)]
    pub battle: MapMode,
    /// Positive relative weight.
    pub weight: f64,
}

impl BattleLink {
    /// Every candidate as a weighted option; a fixed link is one option of weight 1.
    #[must_use]
    pub fn weighted_options(&self) -> Vec<WeightedOption> {
        match self {
            BattleLink::Fixed(battle) => vec![WeightedOption { battle: battle.clone(), weight: 1.0 }],
            BattleLink::Weighted { options } => options.clone(),
        }
    }

    /// Every concrete battle this link can produce.
    pub fn candidates(&self) -> impl Iterator<Item = &MapMode> {
        let (fixed, weighted) = match self {
            BattleLink::Fixed(battle) => (Some(battle), &[][..]),
            BattleLink::Weighted { options } => (None, options.as_slice()),
        };
        fixed.into_iter().chain(weighted.iter().map(|option| &option.battle))
    }

    /// Picks the concrete battle, rolling weighted links; `None` only for an empty weighted link.
    pub fn roll(&self, rng: &mut dyn RngCore) -> Option<&MapMode> {
        match self {
            BattleLink::Fixed(battle) => Some(battle),
            BattleLink::Weighted { options } => roll_weighted(options, rng).map(|option| &option.battle),
        }
    }
}

/// Picks one option by cumulative weight; a single option is returned without drawing.
pub fn roll_weighted<'a>(options: &'a [WeightedOption], rng: &mut dyn RngCore) -> Option<&'a WeightedOption> {
    if options.len() <= 1 {
        return options.first();
    }
    let total: f64 = options.iter().map(|option| option.weight).sum();
    if total <= 0.0 {
        return None;
    }
    let mut threshold = rng.random::<f64>() * total;
    for option in options {
        threshold -= option.weight;
        if threshold < 0.0 {
            return Some(option);
        }
    }
    options.last()
}

/// Parses a battle link in any accepted input form, reporting issues under `path`.
///
/// Accepted forms: `{ map, gamemode }`, `{ options: [{ map, gamemode, weight | probability }] }`,
/// and the normalized `{ kind: "fixed" | "weighted", .. }` form this crate serializes.
///
/// # Errors
/// Returns the issues found when the input matches no form or names an unknown battle.
pub fn parse_link(input: &Value, catalog: &MapCatalog, path: &str) -> Result<BattleLink, Vec<Issue>> {
    let object = as_object(input, path)?;
    if object.contains_key("kind") {
        return parse_normalized(input, catalog, path);
    }
    if object.contains_key("options") {
        return parse_plain_weighted(object, catalog, path);
    }
    parse_plain_fixed(object, catalog, path).map(BattleLink::Fixed)
}

/// Parses a fixed-only battle (used for fallbacks): `{ map, gamemode }`, a normalized fixed link, or
/// the `{ map, mode, mapName, modeName }` shape this crate serializes fallbacks as.
///
/// # Errors
/// Returns the issues found when the input is not a fixed battle the catalog knows.
pub fn parse_fixed(input: &Value, catalog: &MapCatalog, path: &str) -> Result<MapMode, Vec<Issue>> {
    let object = as_object(input, path)?;
    if object.contains_key("kind") {
        return match parse_normalized(input, catalog, path)? {
            BattleLink::Fixed(battle) => Ok(battle),
            BattleLink::Weighted { .. } => Err(vec![Issue::new(path, "Expected a fixed battle, not a weighted one")]),
        };
    }
    if object.contains_key("mode") {
        let battle: MapMode = serde_json::from_value(input.clone()).map_err(|err| vec![Issue::new(path, err.to_string())])?;
        return match catalog.by_ids(&battle.map, &battle.mode) {
            Some(_) => Ok(battle),
            None => Err(vec![Issue::new(path, format!("Unknown Kyber map/mode ids (\"{}\", \"{}\")", battle.map, battle.mode))]),
        };
    }
    parse_plain_fixed(object, catalog, path)
}

/// Borrows the input as a JSON object or reports that it is not one.
fn as_object<'a>(input: &'a Value, path: &str) -> Result<&'a Map<String, Value>, Vec<Issue>> {
    input.as_object().ok_or_else(|| vec![Issue::new(path, "Expected an object")])
}

/// Parses the normalized tagged form and checks every id pair against the catalog.
fn parse_normalized(input: &Value, catalog: &MapCatalog, path: &str) -> Result<BattleLink, Vec<Issue>> {
    let link: BattleLink = serde_json::from_value(input.clone()).map_err(|err| vec![Issue::new(path, err.to_string())])?;
    let unknown: Vec<Issue> = link
        .candidates()
        .filter(|battle| catalog.by_ids(&battle.map, &battle.mode).is_none())
        .map(|battle| Issue::new(path, format!("Unknown Kyber map/mode ids (\"{}\", \"{}\")", battle.map, battle.mode)))
        .collect();
    if let BattleLink::Weighted { options } = &link {
        if options.is_empty() {
            return Err(vec![Issue::new(join(path, "options"), "Expected at least one option")]);
        }
        let mut issues = unknown;
        for (index, option) in options.iter().enumerate() {
            let at = join(&join(path, "options"), &index.to_string());
            if !option.weight.is_finite() || option.weight <= 0.0 {
                issues.push(Issue::new(at.clone(), "Weighted battle option requires a positive weight or probability"));
            }
            if options[..index].iter().any(|seen| seen.battle == option.battle) {
                issues.push(Issue::new(at, "Duplicate battle option"));
            }
        }
        return if issues.is_empty() { Ok(link) } else { Err(issues) };
    }
    if unknown.is_empty() { Ok(link) } else { Err(unknown) }
}

/// Parses `{ map, gamemode }` with no other keys.
fn parse_plain_fixed(object: &Map<String, Value>, catalog: &MapCatalog, path: &str) -> Result<MapMode, Vec<Issue>> {
    reject_unknown_keys(object, &["map", "gamemode"], path)?;
    let map = required_text(object, "map", path)?;
    let mode = required_text(object, "gamemode", path)?;
    catalog.resolve_or_explain(map, mode).map_err(|message| vec![Issue::new(path, message)])
}

/// Parses `{ options: [...] }` with plain-English options and rejects duplicate battles.
fn parse_plain_weighted(object: &Map<String, Value>, catalog: &MapCatalog, path: &str) -> Result<BattleLink, Vec<Issue>> {
    reject_unknown_keys(object, &["options"], path)?;
    let options_path = join(path, "options");
    let Some(raw_options) = object.get("options").and_then(Value::as_array) else {
        return Err(vec![Issue::new(options_path, "Expected an array of options")]);
    };
    if raw_options.is_empty() {
        return Err(vec![Issue::new(options_path, "Expected at least one option")]);
    }
    let mut issues = Vec::new();
    let mut options: Vec<WeightedOption> = Vec::new();
    for (index, raw) in raw_options.iter().enumerate() {
        let option_path = join(&options_path, &index.to_string());
        match parse_plain_option(raw, catalog, &option_path) {
            Ok(option) if options.iter().any(|seen| same_battle(&seen.battle, &option.battle)) => issues.push(Issue::new(
                option_path,
                format!("Duplicate battle option ({}, {})", option.battle.map_name, option.battle.mode_name),
            )),
            Ok(option) => options.push(option),
            Err(found) => issues.extend(found),
        }
    }
    if issues.is_empty() { Ok(BattleLink::Weighted { options }) } else { Err(issues) }
}

/// Parses one `{ map, gamemode, weight | probability }` option.
fn parse_plain_option(raw: &Value, catalog: &MapCatalog, path: &str) -> Result<WeightedOption, Vec<Issue>> {
    let object = as_object(raw, path)?;
    reject_unknown_keys(object, &["map", "gamemode", "weight", "probability"], path)?;
    let weight = ["weight", "probability"]
        .iter()
        .find_map(|key| object.get(*key).and_then(Value::as_f64))
        .filter(|weight| weight.is_finite() && *weight > 0.0)
        .ok_or_else(|| vec![Issue::new(path, "Weighted battle option requires a positive weight or probability")])?;
    let battle = parse_plain_fixed_keys(object, catalog, path)?;
    Ok(WeightedOption { battle, weight })
}

/// Resolves the `map` and `gamemode` keys of an object already checked for stray keys.
fn parse_plain_fixed_keys(object: &Map<String, Value>, catalog: &MapCatalog, path: &str) -> Result<MapMode, Vec<Issue>> {
    let map = required_text(object, "map", path)?;
    let mode = required_text(object, "gamemode", path)?;
    catalog.resolve_or_explain(map, mode).map_err(|message| vec![Issue::new(path, message)])
}

/// Reads a required non-empty string field.
fn required_text<'a>(object: &'a Map<String, Value>, key: &str, path: &str) -> Result<&'a str, Vec<Issue>> {
    object
        .get(key)
        .and_then(Value::as_str)
        .filter(|text| !text.is_empty())
        .ok_or_else(|| vec![Issue::new(join(path, key), format!("Expected a non-empty \"{key}\" string"))])
}

/// Reports keys outside `allowed`, matching the strict plain-English input forms.
fn reject_unknown_keys(object: &Map<String, Value>, allowed: &[&str], path: &str) -> Result<(), Vec<Issue>> {
    let stray: Vec<Issue> = object
        .keys()
        .filter(|key| !allowed.contains(&key.as_str()))
        .map(|key| Issue::new(path, format!("Unrecognized key: \"{key}\"")))
        .collect();
    if stray.is_empty() { Ok(()) } else { Err(stray) }
}

/// True when two battles use the same Kyber level and mode.
fn same_battle(left: &MapMode, right: &MapMode) -> bool {
    left.map == right.map && left.mode == right.mode
}

/// Appends one segment to a dotted path.
pub(crate) fn join(path: &str, segment: &str) -> String {
    if path.is_empty() { segment.to_owned() } else { format!("{path}.{segment}") }
}

#[cfg(test)]
mod tests {
    use rand::SeedableRng;
    use rand_chacha::ChaCha8Rng;
    use serde_json::json;

    use super::*;

    fn catalog() -> MapCatalog {
        MapCatalog::shipped()
    }

    #[test]
    fn plain_fixed_input_resolves_to_kyber_ids() {
        let link = parse_link(&json!({"map": "Tatooine", "gamemode": "Galactic Assault"}), &catalog(), "battle").unwrap();
        let BattleLink::Fixed(battle) = link else { panic!("expected fixed") };
        assert_eq!(battle.map, "Levels/MP/Tatooine_01/Tatooine_01");
    }

    #[test]
    fn plain_fixed_input_rejects_stray_keys() {
        let issues = parse_link(&json!({"map": "Tatooine", "gamemode": "Galactic Assault", "x": 1}), &catalog(), "battle")
            .unwrap_err();
        assert_eq!(issues[0].message(), "Unrecognized key: \"x\"");
    }

    #[test]
    fn weighted_input_accepts_probability_as_weight() {
        let input = json!({"options": [
            {"map": "Tatooine", "gamemode": "Galactic Assault", "probability": 0.5},
            {"map": "Hoth", "gamemode": "Galactic Assault", "weight": 2}
        ]});
        let BattleLink::Weighted { options } = parse_link(&input, &catalog(), "battle").unwrap() else { panic!() };
        assert_eq!(options.iter().map(|o| o.weight).collect::<Vec<_>>(), vec![0.5, 2.0]);
    }

    #[test]
    fn weighted_input_needs_a_positive_weight() {
        let input = json!({"options": [{"map": "Tatooine", "gamemode": "Galactic Assault", "weight": 0}]});
        let issues = parse_link(&input, &catalog(), "battle").unwrap_err();
        assert_eq!(issues[0].message(), "Weighted battle option requires a positive weight or probability");
    }

    #[test]
    fn weighted_input_rejects_duplicate_battles() {
        let input = json!({"options": [
            {"map": "Tatooine", "gamemode": "Galactic Assault", "weight": 1},
            {"map": "tatooine", "gamemode": "galactic assault", "weight": 1}
        ]});
        let issues = parse_link(&input, &catalog(), "battle").unwrap_err();
        assert_eq!(issues[0].path(), "battle.options.1");
        assert!(issues[0].message().starts_with("Duplicate battle option"));
    }

    #[test]
    fn normalized_form_round_trips() {
        let link = parse_link(&json!({"map": "Hoth", "gamemode": "Galactic Assault"}), &catalog(), "").unwrap();
        let again = parse_link(&serde_json::to_value(&link).unwrap(), &catalog(), "").unwrap();
        assert_eq!(link, again);
    }

    #[test]
    fn normalized_form_rejects_unknown_ids() {
        let input = json!({"kind": "fixed", "map": "Nope", "mode": "Nope", "mapName": "N", "modeName": "N"});
        let issues = parse_link(&input, &catalog(), "x").unwrap_err();
        assert_eq!(issues[0].message(), "Unknown Kyber map/mode ids (\"Nope\", \"Nope\")");
    }

    #[test]
    fn single_option_roll_does_not_draw() {
        let mut rng = ChaCha8Rng::seed_from_u64(1);
        let option = WeightedOption { battle: catalog().resolve("Hoth", "Galactic Assault").unwrap().clone(), weight: 1.0 };
        let before = rng.clone();
        assert!(roll_weighted(std::slice::from_ref(&option), &mut rng).is_some());
        assert_eq!(rng, before);
    }

    #[test]
    fn rolls_follow_weights() {
        let cat = catalog();
        let heavy = WeightedOption { battle: cat.resolve("Hoth", "Galactic Assault").unwrap().clone(), weight: 9.0 };
        let light = WeightedOption { battle: cat.resolve("Tatooine", "Galactic Assault").unwrap().clone(), weight: 1.0 };
        let options = [heavy, light];
        let mut rng = ChaCha8Rng::seed_from_u64(7);
        let heavy_hits = (0..2000).filter(|_| roll_weighted(&options, &mut rng).unwrap().weight > 5.0).count();
        assert!((1650..1950).contains(&heavy_hits), "{heavy_hits}");
    }
}
