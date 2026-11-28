//! The planner gc-ai shipped before the strategic AI, kept as the baseline self-play measures against.

use gc_content::{PlanetId, Side};
use gc_domain::{Actor, Campaign, Command, Cx};
use rand::Rng;
use rand::seq::{IndexedRandom, SliceRandom};

/// Chance the old planner preferred a neutral or enemy neighbor over any neighbor.
const AGGRESSION: f64 = 0.85;
/// Chance the old planner tried to build a ship.
const SHIP_CHANCE: f64 = 0.45;
/// Most shop purchases per turn.
const MAX_PURCHASES: usize = 4;

/// The old planner's turn: one random jump, maybe a ship, up to four random purchases, then confirm.
pub fn plan_turn(campaign: &Campaign, side: Side, cx: &mut Cx<'_>) -> Vec<Command> {
    let mut draft = campaign.clone();
    let mut commands = Vec::new();
    let mut try_command = |draft: &mut Campaign, cx: &mut Cx<'_>, command: Command| {
        let accepted = draft.handle(Actor::Ai(side), command.clone(), cx).is_ok();
        if accepted {
            commands.push(command);
        }
        accepted
    };
    if let Some(order) = choose_move(&draft, side, cx) {
        try_command(&mut draft, cx, order);
    }
    if draft.economy(side).credits().get() > 0 {
        if cx.rng.random::<f64>() < SHIP_CHANCE {
            let mut planets: Vec<PlanetId> = draft.snapshot().galaxy.planets().iter().map(|planet| planet.id().clone()).collect();
            planets.shuffle(cx.rng);
            for planet in planets {
                if draft.board().can_build_at(side, draft.snapshot().factions[side].id.as_str(), planet.as_str(), &draft.snapshot().galaxy) && try_command(&mut draft, cx, Command::BuyShip { planet }) {
                    break;
                }
            }
        }
        let mut items: Vec<_> = draft.snapshot().catalogs[side].items.iter().map(|item| item.id().clone()).collect();
        items.shuffle(cx.rng);
        let mut bought = 0;
        for item in items {
            if bought >= MAX_PURCHASES || draft.economy(side).credits().get() == 0 {
                break;
            }
            if try_command(&mut draft, cx, Command::BuyItem { item }) {
                bought += 1;
            }
        }
    }
    commands.push(Command::ConfirmTurn);
    commands
}

/// One jump for a random living ship: usually toward a world the side does not own.
fn choose_move(campaign: &Campaign, side: Side, cx: &mut Cx<'_>) -> Option<Command> {
    let fleet = campaign.board().fleet(side);
    let mut ships: Vec<_> = fleet.ships().iter().filter(|ship| ship.planet.is_some() && !ship.destroyed_this_turn).collect();
    ships.shuffle(cx.rng);
    let galaxy = &campaign.snapshot().galaxy;
    for ship in ships {
        let from = ship.planet.as_ref()?;
        let open: Vec<&PlanetId> = galaxy.neighbors(from.as_str()).into_iter().filter(|to| !campaign.board().side_ship_at(side, to.as_str())).collect();
        if open.is_empty() {
            continue;
        }
        let foreign: Vec<&PlanetId> = open.iter().copied().filter(|to| campaign.board().owner(to.as_str()) != Some(side)).collect();
        let pool = if !foreign.is_empty() && cx.rng.random::<f64>() < AGGRESSION { foreign } else { open };
        if let Some(to) = pool.choose(cx.rng) {
            return Some(Command::SetOrder { ship: ship.id, to: (*to).clone() });
        }
    }
    None
}
