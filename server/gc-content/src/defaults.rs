//! The galaxy new campaigns start on, read from the same `galaxy-defaults.json` the client uses.

use serde::Deserialize;

use crate::Slug;

/// Shared defaults file; change the galaxy id there, not here.
const DEFAULTS: &str = include_str!("../../../content/galaxy-defaults.json");

/// Shape of `galaxy-defaults.json`.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Defaults {
    galaxy_id: String,
}

/// Galaxy id new campaigns default to.
///
/// # Panics
/// Panics if `defaults.json` is malformed or its id is not a slug, which a unit test rules out.
#[must_use]
pub fn default_galaxy_id() -> Slug {
    let defaults: Defaults = serde_json::from_str(DEFAULTS).expect("defaults.json parses");
    Slug::parse(&defaults.galaxy_id).expect("default galaxy id is a slug")
}

#[cfg(test)]
mod tests {
    use super::default_galaxy_id;

    #[test]
    fn the_shared_defaults_file_names_a_slug() {
        assert_ne!(default_galaxy_id().as_str(), "");
    }
}
