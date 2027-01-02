//! Board views: planets with derived marks, and fleets with secrets hidden from the other side.

use gc_content::{PlanetId, Side};
use serde::Serialize;

use super::rewards::BonusView;
use crate::board::Ship;
use crate::campaign::Campaign;
use crate::ids::{Credits, PlayerId, ShipId};
use crate::orders::Vote;
use crate::phase::Phase;

/// One planet as a viewer sees it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[expect(clippy::struct_excessive_bools, reason = "independent map marks the client draws")]
#[serde(rename_all = "camelCase")]
pub struct PlanetView {
    /// Planet id.
    pub id: PlanetId,
    /// Owner.
    pub owner: Option<Side>,
    /// False for waypoints.
    pub capturable: bool,
    /// True when the owner's capital.
    pub is_capital: bool,
    /// True when living ships of both sides orbit it.
    pub contested: bool,
    /// True while the live battle is fought here.
    pub in_battle: bool,
    /// Sides with a living ship here.
    pub fleets_present: Vec<Side>,
    /// Bonus rows with their credit amounts and item names.
    pub bonuses: Vec<BonusView>,
    /// Credits the viewer's side earns by capturing this world from its owner.
    pub attack_win: Credits,
    /// Credits the viewer's side earns by losing an attack here.
    pub attack_loss: Credits,
    /// Credits the viewer's side earns by holding this world against an attack while it owns it; zero otherwise.
    pub defend: Credits,
    /// Credits the viewer's side earns by taking this world while it is neutral; zero otherwise.
    pub conquer: Credits,
}

/// One teammate's vote on a ship.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShipVoter {
    /// Voter name.
    pub name: String,
    /// Voted destination.
    pub target: PlanetId,
}

/// Advisory votes on one of the viewer's ships.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShipVotes {
    /// Connected teammates voting for this ship.
    pub count: u32,
    /// The viewer's target on this ship.
    pub my_vote: Option<PlanetId>,
    /// Votes by name, sorted.
    pub voters: Vec<ShipVoter>,
}

/// One ship as a viewer sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShipView {
    /// Ship id.
    pub id: ShipId,
    /// Planet, if on the board.
    pub planet: Option<PlanetId>,
    /// Planned jump (own side only).
    pub order: Option<PlanetId>,
    /// Destroyed or stranded this turn.
    pub destroyed: bool,
    /// Turn bought, while news.
    pub purchased_turn: Option<u32>,
    /// Turn respawned, while news.
    pub regenerated_turn: Option<u32>,
    /// Advisory votes (own side only).
    pub votes: ShipVotes,
}

/// A lost last ship waiting to respawn; both sides see it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitingView {
    /// The id it will have.
    pub id: ShipId,
    /// Where it waits, if a world was free.
    pub planet: Option<PlanetId>,
    /// Turns until it is a ship again; 0 when its wait is over and no world is free.
    pub turns: u32,
}

/// Teammates' hold votes; the commander is not counted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HoldVotes {
    /// Teammates voting to hold.
    pub voted: u32,
    /// Teammates who may vote.
    pub voters: u32,
    /// True when the viewer votes to hold.
    pub my_vote: bool,
}

/// One side's fleet.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FleetView {
    /// Ships the viewer may see.
    pub ships: Vec<ShipView>,
    /// The ship waiting to respawn; it is not one of `ships` and counts against `max_ships`.
    pub respawning: Option<WaitingView>,
    /// True when the side ended its turn.
    pub done: bool,
    /// Hold tally (own side only).
    pub hold_votes: HoldVotes,
    /// Credits per new ship.
    pub ship_cost: Credits,
    /// Ship cap.
    pub max_ships: u32,
    /// First turn the side may buy a ship again while a high-income AI's ship cooldown runs (own side only).
    pub next_ship_turn: Option<u32>,
}

/// The viewer's single turn vote.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum MyVote {
    /// A ship move.
    Move {
        /// The ship.
        ship: ShipId,
        /// The destination.
        to: PlanetId,
    },
    /// Hold.
    Hold,
}

impl Campaign {
    /// Every planet with derived marks and the viewer side's payouts.
    pub(super) fn planet_views(&self, side: Option<Side>) -> Vec<PlanetView> {
        let galaxy = &self.snapshot().galaxy;
        let battle_planet = match &self.turn().phase {
            Phase::Battle { fight, .. } => Some(fight.planet.clone()),
            _ => None,
        };
        galaxy
            .planets()
            .iter()
            .map(|planet| {
                let id = planet.id();
                let owner = self.board().owner(id.as_str());
                let present: Vec<Side> =
                    Side::BOTH.into_iter().filter(|each| self.visible_ship_at(*each, id.as_str(), side)).collect();
                let (attack_win, attack_loss) = side.map_or((Credits::ZERO, Credits::ZERO), |side| self.attack_payout(id.as_str(), side));
                let defend = match side {
                    Some(side) if owner == Some(side) => self.defend_payout(id.as_str(), side),
                    _ => Credits::ZERO,
                };
                let conquer = match side {
                    Some(side) if planet.capturable() && owner.is_none() => self.conquest_credits(side),
                    _ => Credits::ZERO,
                };
                PlanetView {
                    id: id.clone(),
                    owner,
                    capturable: planet.capturable(),
                    is_capital: owner.is_some() && planet.capital() == owner,
                    contested: present.len() == 2,
                    in_battle: battle_planet.as_ref() == Some(id),
                    fleets_present: present,
                    bonuses: self.bonus_views(planet, side),
                    attack_win,
                    attack_loss,
                    defend,
                    conquer,
                }
            })
            .collect()
    }

    /// True when `viewer` may see a ship of `side` that was not destroyed this turn orbiting the planet;
    /// the other side's hulls bought this turn stay hidden as in [`Campaign::fleet_view`].
    fn visible_ship_at(&self, side: Side, planet: &str, viewer: Option<Side>) -> bool {
        let hide_new = viewer != Some(side) && self.hides_new_ships(side);
        let turn = self.turn().number;
        let hidden = |ship: &&Ship| ship.destroyed_this_turn || (hide_new && ship.purchased_turn == Some(turn));
        self.board()
            .fleet(side)
            .ships()
            .iter()
            .filter(|ship| !hidden(ship))
            .any(|ship| ship.planet.as_ref().is_some_and(|id| id.as_str() == planet))
    }

    /// One side's fleet as `viewer_side` sees it.
    pub(super) fn fleet_view(&self, fleet_side: Side, viewer_side: Option<Side>, me: Option<PlayerId>) -> FleetView {
        let ours = viewer_side == Some(fleet_side);
        let hide_new = !ours && self.hides_new_ships(fleet_side);
        let turn = self.turn().number;
        let ships = self
            .board()
            .fleet(fleet_side)
            .ships()
            .iter()
            .filter(|ship| !(hide_new && ship.purchased_turn == Some(turn)))
            .map(|ship| self.ship_view(fleet_side, ship, ours, me))
            .collect();
        let respawning = self.board().fleet(fleet_side).waiting().map(|waiting| WaitingView {
            id: waiting.ship,
            planet: waiting.planet.clone(),
            turns: waiting.returns_turn.saturating_sub(turn),
        });
        FleetView {
            ships,
            respawning,
            done: self.orders(fleet_side).done(),
            hold_votes: if ours { self.hold_votes(fleet_side, me) } else { HoldVotes::default() },
            ship_cost: self.market(fleet_side).ship_price(self.snapshot().factions[fleet_side].ship_cost),
            max_ships: self.meta().settings.gameplay.max_ships,
            next_ship_turn: if ours { self.next_ship_turn(fleet_side) } else { None },
        }
    }

    /// Ships `side` bought this turn that the other side cannot see yet; the client animates their reveal.
    #[must_use]
    pub fn hidden_purchases(&self, side: Side) -> u64 {
        if !self.hides_new_ships(side) {
            return 0;
        }
        let turn = self.turn().number;
        let ships = self.board().fleet(side).ships().iter().filter(|ship| ship.purchased_turn == Some(turn)).count();
        u64::try_from(ships).unwrap_or(u64::MAX)
    }

    /// True while the other side must not yet see `side`'s ships bought this turn.
    fn hides_new_ships(&self, side: Side) -> bool {
        match &self.turn().phase {
            Phase::Planning { .. } => true,
            Phase::Battle { cursor, .. } => cursor.waiting(side),
            Phase::Lobby | Phase::GameOver { .. } => false,
        }
    }

    /// One ship; orders and votes only for its own side.
    fn ship_view(&self, side: Side, ship: &Ship, ours: bool, me: Option<PlayerId>) -> ShipView {
        ShipView {
            id: ship.id,
            planet: ship.planet.clone(),
            order: if ours { ship.order.clone() } else { None },
            destroyed: ship.destroyed_this_turn,
            purchased_turn: ship.purchased_turn,
            regenerated_turn: ship.regenerated_turn,
            votes: if ours { self.ship_votes(side, ship.id, me) } else { ShipVotes::default() },
        }
    }

    /// Connected teammates' votes for one ship.
    fn ship_votes(&self, side: Side, ship: ShipId, me: Option<PlayerId>) -> ShipVotes {
        let mut voters = Vec::new();
        let mut my_vote = None;
        for (voter, vote) in self.orders(side).votes() {
            let Vote::Move { ship: voted, to } = vote else {
                continue;
            };
            if *voted != ship {
                continue;
            }
            let Some(player) = self.roster().get(*voter).filter(|player| player.active_on(side)) else {
                continue;
            };
            voters.push(ShipVoter { name: player.name.clone(), target: to.clone() });
            if Some(*voter) == me {
                my_vote = Some(to.clone());
            }
        }
        voters.sort_by(|a, b| a.name.cmp(&b.name).then_with(|| a.target.cmp(&b.target)));
        ShipVotes { count: u32::try_from(voters.len()).unwrap_or(u32::MAX), my_vote, voters }
    }

    /// Connected non-commander teammates' hold votes.
    fn hold_votes(&self, side: Side, me: Option<PlayerId>) -> HoldVotes {
        let commander = self.office(side).commander();
        let eligible: Vec<PlayerId> = self.roster().active(side).into_iter().filter(|id| Some(*id) != commander).collect();
        let holding: Vec<&PlayerId> = eligible.iter().filter(|id| self.orders(side).holds(**id)).collect();
        HoldVotes {
            voted: u32::try_from(holding.len()).unwrap_or(u32::MAX),
            voters: u32::try_from(eligible.len()).unwrap_or(u32::MAX),
            my_vote: me.is_some_and(|me| holding.contains(&&me)),
        }
    }

    /// The viewer's vote, if any.
    pub(super) fn my_vote(&self, side: Side, me: PlayerId) -> Option<MyVote> {
        match self.orders(side).votes().get(&me)? {
            Vote::Move { ship, to } => Some(MyVote::Move { ship: *ship, to: to.clone() }),
            Vote::Hold => Some(MyVote::Hold),
        }
    }
}
