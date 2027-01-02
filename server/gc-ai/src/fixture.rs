//! Test fixtures: real campaigns on the spec and shipped galaxies, read through a commander's view.

#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

use gc_content::{PlanetId, Side};
use gc_domain::{CampaignView, Command, PlayerId, Viewer};

use crate::map::Map;
use crate::state::State;

/// A started singleplayer campaign on `galaxy` under `win`, with the AI commanding both sides.
pub(crate) fn campaign(galaxy: &str, win: &str) -> support::Driver {
    campaign_with(galaxy, win, &serde_json::json!({ "startingUnits": 5 }))
}

/// [`campaign`] with the gameplay settings `gameplay`.
pub(crate) fn campaign_with(galaxy: &str, win: &str, gameplay: &serde_json::Value) -> support::Driver {
    started(serde_json::json!({ "galaxyId": galaxy, "winCondition": win, "gameplay": gameplay }))
}

/// The map and board `side` plans from in a Clone Wars campaign on the Classic galaxy: A is the Republic, B the
/// Separatists.
pub(crate) fn clone_wars(side: Side) -> (Map, State, CampaignView) {
    let factions = serde_json::json!({ "a": "galactic-republic", "b": "separatist-alliance" });
    board_from(&started(serde_json::json!({ "galaxyId": "classic-galaxy", "winCondition": "all-planets", "factions": factions })), side)
}

/// A started singleplayer campaign with `settings`, the AI commanding both sides.
fn started(settings: serde_json::Value) -> support::Driver {
    let options = support::Options { seats: vec![support::seat(0, Side::A)], play: gc_domain::Play::Singleplayer, settings, ..support::Options::default() };
    let mut driver = support::Driver::started(&options);
    driver.player(0, Command::AssignSide { player: PlayerId::new(0), side: None }).expect("the host steps off its side");
    driver
}

/// The shipped content campaigns are played with.
pub(crate) fn content() -> gc_content::Content {
    support::content()
}

/// The view `side`'s commander has of the campaign.
pub(crate) fn view(driver: &support::Driver, side: Side) -> CampaignView {
    driver.campaign.view(Viewer::Commander(side), driver.now())
}

/// The map and board `side` plans from on `galaxy` under `win`.
pub(crate) fn board(galaxy: &str, win: &str, side: Side) -> (Map, State, CampaignView) {
    board_from(&campaign(galaxy, win), side)
}

/// The map and board `side` plans from in `driver`'s campaign.
pub(crate) fn board_from(driver: &support::Driver, side: Side) -> (Map, State, CampaignView) {
    let view = view(driver, side);
    let map = Map::new(&view, side);
    let state = State::new(&view, &map);
    (map, state, view)
}

/// The index of a planet by id.
pub(crate) fn at(map: &Map, id: &str) -> usize {
    map.find(&PlanetId::new(id)).unwrap_or_else(|| panic!("planet {id} is on the map"))
}
