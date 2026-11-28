//! Smoke tests for the campaign entry point; the full spec lives in the crate's `tests/` folder.

use super::*;

#[test]
fn hosting_defaults_to_a_dedicated_multiplayer_server() {
    assert_eq!(Hosting::default(), Hosting { mods_editable: false, singleplayer: false });
}
