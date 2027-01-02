//! Smoke tests for the campaign entry point; the full spec lives in the crate's `tests/` folder.

use super::*;
use serde_json::{Value, json};

/// Hosting as `saved` wrote it.
fn hosting(saved: Value) -> Hosting {
    serde_json::from_value(saved).unwrap()
}

#[test]
fn hosting_saved_by_0_1_1_reads_as_singleplayer_or_pvp() {
    assert_eq!(hosting(json!({ "modsEditable": true, "singleplayer": true })).play, Play::Singleplayer);
    assert_eq!(hosting(json!({ "modsEditable": true, "singleplayer": false })).play, Play::Pvp);
}

#[test]
fn hosting_saves_its_mode_and_reads_it_back() {
    for play in [Play::Singleplayer, Play::Coop, Play::Pvp] {
        let saved = serde_json::to_value(Hosting { mods_editable: true, play }).unwrap();
        assert_eq!(saved.get("singleplayer"), None);
        assert_eq!(hosting(saved).play, play);
    }
}

#[test]
fn hosting_defaults_to_a_dedicated_multiplayer_server() {
    assert_eq!(Hosting::default(), Hosting { mods_editable: false, play: Play::Pvp });
}
