//! Planning rules: commander orders, ship and shop purchases, end of turn, and teammates' advisory votes.

use gc_content::{PlanetId, Side, Slug};

use super::{Campaign, market_of};
use crate::command::Actor;
use crate::cx::Cx;
use crate::event::Event;
use crate::hunt::Hunt;
use crate::ids::{PlayerId, ShipId};
use crate::orders::Vote;
use crate::reject::Reject;

impl Campaign {
    /// Keeps what the AI will remember about its invasion targets.
    pub(super) fn remember_hunt(&mut self, actor: Actor, hunt: Hunt) -> Result<(), Reject> {
        let side = self.commanded_side(actor)?;
        self.hunts[side] = hunt;
        Ok(())
    }

    /// Plans one ship's jump to a neighboring planet without a friendly ship; one moving ship per side.
    pub(super) fn set_order(&mut self, actor: Actor, ship: ShipId, to: PlanetId) -> Result<(), Reject> {
        let side = self.commanded_side(actor)?;
        if self.orders[side].done() {
            return Err(Reject::TurnEnded);
        }
        let fleet = self.board.fleet(side);
        let from = fleet.ship(ship).and_then(|row| row.planet.clone()).ok_or(Reject::UnknownShip)?;
        if fleet.other_ship_moving(ship) {
            return Err(Reject::AnotherShipMoving);
        }
        let legal = to != from
            && self.snapshot.galaxy.adjacent(from.as_str(), to.as_str())
            && !self.board.side_ship_at(side, to.as_str());
        if !legal {
            return Err(Reject::IllegalJump);
        }
        if let Some(row) = self.board.fleet_mut(side).ship_mut(ship) {
            row.order = Some(to);
        }
        Ok(())
    }

    /// Cancels a ship's planned jump.
    pub(super) fn clear_order(&mut self, actor: Actor, ship: ShipId) -> Result<(), Reject> {
        let side = self.commanded_side(actor)?;
        let row = self.board.fleet_mut(side).ship_mut(ship).filter(|row| row.planet.is_some()).ok_or(Reject::UnknownShip)?;
        if self.orders[side].done() {
            return Err(Reject::TurnEnded);
        }
        row.order = None;
        Ok(())
    }

    /// Builds a ship on an owned, empty shipyard (never a capital as such), paid from the treasury after shipyard discounts.
    pub(super) fn buy_ship(&mut self, actor: Actor, planet: PlanetId) -> Result<(), Reject> {
        let side = self.commanded_side(actor)?;
        if self.orders[side].done() {
            return Err(Reject::TurnEnded);
        }
        let cap = usize::try_from(self.meta.settings.gameplay.max_ships).unwrap_or(usize::MAX);
        if self.board.fleet(side).ships().len() >= cap {
            return Err(Reject::ShipLimit);
        }
        if self.next_ship_turn(side).is_some() {
            return Err(Reject::ShipCooldown);
        }
        let faction = self.snapshot.factions[side].id.as_str();
        if !self.board.can_build_at(side, faction, planet.as_str(), &self.snapshot.galaxy) {
            return Err(Reject::BadBuildPlanet);
        }
        let price = market_of(&self.snapshot, &self.board, &self.meta, &self.turn, side, self.ai_sides().contains(&side)).ship_price(self.snapshot.factions[side].ship_cost);
        self.economy[side].pay(price)?;
        let ship = self.board.build(side, planet.clone(), self.turn.number);
        self.emit(Event::ShipBuilt {
            side,
            ship,
            planet,
            price,
        });
        Ok(())
    }

    /// Refuses shop commands when the host turned the shop off.
    pub(super) fn shop_open(&self) -> Result<(), Reject> {
        if self.meta.settings.shop_is_on() { Ok(()) } else { Err(Reject::ShopDisabled) }
    }

    /// Buys a shop row or the next upgrade rung outright for this turn's battles.
    pub(super) fn buy_item(&mut self, actor: Actor, item: &str) -> Result<(), Reject> {
        let side = self.commanded_side(actor)?;
        if self.orders[side].done() {
            return Err(Reject::TurnEnded);
        }
        let market = market_of(&self.snapshot, &self.board, &self.meta, &self.turn, side, self.ai_sides().contains(&side));
        let purchase = market.buy(item, &mut self.economy[side])?;
        self.emit(Event::ItemBought { side, purchase });
        Ok(())
    }

    /// Ends the side's turn; `skip` drops every planned jump first. Planning ends once both sides are done.
    /// A side with no ship on the board may still end its turn, so a stranded side never stalls the campaign.
    pub(super) fn end_side_turn(&mut self, actor: Actor, skip: bool, cx: &mut Cx<'_>) -> Result<(), Reject> {
        let side = self.commanded_side(actor)?;
        if self.orders[side].done() {
            return Err(Reject::TurnEnded);
        }
        if skip {
            let ids: Vec<ShipId> = self.board.fleet(side).ships().iter().map(|ship| ship.id).collect();
            for id in ids {
                if let Some(row) = self.board.fleet_mut(side).ship_mut(id) {
                    row.order = None;
                }
            }
        }
        self.orders[side].set_done(true);
        if Side::BOTH.iter().all(|each| self.orders[*each].done()) {
            self.finish_planning(cx);
        }
        Ok(())
    }

    /// Takes back End turn while the other side is still planning.
    pub(super) fn reopen_turn(&mut self, actor: Actor) -> Result<(), Reject> {
        let side = self.commanded_side(actor)?;
        if !self.orders[side].done() {
            return Err(Reject::TurnOpen);
        }
        self.orders[side].set_done(false);
        Ok(())
    }

    /// A teammate's advisory vote for a shop row the side can still buy.
    pub(super) fn shop_vote(&mut self, player: PlayerId, item: Slug) -> Result<(), Reject> {
        let side = self.active_side(player)?;
        if self.offices[side].is_commander(player) {
            return Err(Reject::CommanderCannot);
        }
        let market = self.market(side);
        let entry = market.catalog.find(item.as_str()).ok_or(Reject::UnknownItem)?;
        if market.finished(entry, &self.economy[side]) {
            return Err(Reject::ItemFinished);
        }
        self.economy[side].vote(player, item);
        Ok(())
    }

    /// A teammate takes back their shop vote; with no vote left (bought or reset), nothing changes.
    pub(super) fn clear_shop_vote(&mut self, player: PlayerId) -> Result<(), Reject> {
        let side = self.active_side(player)?;
        if self.offices[side].is_commander(player) {
            return Err(Reject::CommanderCannot);
        }
        self.economy[side].forget_voter(player);
        Ok(())
    }

    /// A teammate's advisory vote for one ship's jump to a neighboring planet no friendly ship holds.
    pub(super) fn fleet_vote(&mut self, player: PlayerId, ship: ShipId, to: PlanetId) -> Result<(), Reject> {
        let side = self.active_side(player)?;
        if self.offices[side].is_commander(player) {
            return Err(Reject::CommanderCannot);
        }
        if self.orders[side].done() {
            return Err(Reject::TurnEnded);
        }
        let fleet = self.board.fleet(side);
        let row = fleet.ship(ship).ok_or(Reject::UnknownShip)?;
        let adjacent = row.planet.as_ref().is_some_and(|from| self.snapshot.galaxy.adjacent(from.as_str(), to.as_str()));
        let friendly = fleet.ships().iter().any(|other| other.id != ship && other.planet.as_ref() == Some(&to));
        if !adjacent || friendly {
            return Err(Reject::BadVoteTarget);
        }
        self.orders[side].vote(player, Vote::Move { ship, to });
        Ok(())
    }

    /// A teammate's advisory vote to hold; `None` toggles it.
    pub(super) fn hold_vote(&mut self, player: PlayerId, hold: Option<bool>) -> Result<(), Reject> {
        let side = self.active_side(player)?;
        if self.offices[side].is_commander(player) {
            return Err(Reject::CommanderCannot);
        }
        if self.orders[side].done() {
            return Err(Reject::TurnEnded);
        }
        let holding = self.orders[side].holds(player);
        if hold.unwrap_or(!holding) {
            self.orders[side].vote(player, Vote::Hold);
        } else if holding {
            self.orders[side].forget_voter(player);
        }
        Ok(())
    }
}
