//! Test fixtures: real campaigns on the spec and shipped galaxies, read through a commander's view.

#[path = "../../gc-domain/tests/support/mod.rs"]
mod support;

use gc_content::{PlanetId, Side};
use gc_domain::{CampaignView, Command, PlayerId, Viewer};

use crate::map::Map;
use crate::state::State;

/// A started singleplayer campaign on `galaxy` under `win`, with the AI commanding both sides.
pub(crate) fn campaign(galaxy: &str, win: &str) -> support::Driver {
    let options = support::Options {
        seats: vec![support::seat(0, Side::A)],
        singleplayer: true,
        settings: serde_json::json!({ "galaxyId": galaxy, "winCondition": win, "gameplay": { "startingUnits": 5 } }),
        ..support::Options::default()
    };
    let mut driver = support::Driver::started(&options);
    driver.player(0, Command::AssignSide { player: PlayerId::new(0), side: None }).expect("the host steps off its side");
    driver
}

/// The view `side`'s commander has of the campaign.
pub(crate) fn view(driver: &support::Driver, side: Side) -> CampaignView {
    driver.campaign.view(Viewer::Commander(side), driver.now())
}

/// The map and board `side` plans from on `galaxy` under `win`.
pub(crate) fn board(galaxy: &str, win: &str, side: Side) -> (Map, State, CampaignView) {
    let view = view(&campaign(galaxy, win), side);
    let map = Map::new(&view, side);
    let state = State::new(&view, &map);
    (map, state, view)
}

/// The index of a planet by id.
pub(crate) fn at(map: &Map, id: &str) -> usize {
    map.find(&PlanetId::new(id)).unwrap_or_else(|| panic!("planet {id} is on the map"))
}
