//! The turn engine: open planning, resolve both sides' moves in order, pause for battles, end the turn.

use gc_content::{ItemCategory, PlanetId, Side, trade_units};

use super::Campaign;
use crate::battle::{Fight, HostStatus, Stage};
use crate::clock::Clock;
use crate::cx::Cx;
use crate::economy::TrendPoint;
use crate::event::{Event, IncomeSource};
use crate::ids::{Credits, ShipId};
use crate::phase::{Cursor, Phase};
use crate::selection::{ground_battle, orbit_battle, playable};
use crate::snapshot::CatalogItem;
use crate::settings::WinCondition;

/// What one side's resolution step produced.
enum Step {
    /// Every order resolved without a battle.
    Done,
    /// An arrival started a battle.
    Battle(Fight),
    /// A capture won the campaign.
    Won(Side),
}

impl Campaign {
    /// Opens the planning window of the current turn.
    pub(super) fn begin_planning(&mut self, cx: &Cx<'_>) {
        self.turn.pack_players = self.effective_players_per_side();
        self.board.reset_for_turn(self.turn.number);
        for side in Side::BOTH {
            self.orders[side].reset();
            self.economy[side].reset_for_turn();
            let troops = self.troop_stock(side);
            self.economy[side].open_turn_record(self.turn.number, troops);
        }
        let clock = Clock::start(cx.now, self.turn_seconds());
        self.turn.phase = Phase::Planning { clock };
        self.emit(Event::TurnStarted { turn: self.turn.number });
        self.open_offices(cx.now);
    }

    /// Players per side for pack sizes: connected humans averaged over the sides humans play, rounded up; the AI's
    /// side, bots and offline seats never count.
    fn effective_players_per_side(&self) -> u32 {
        let ai = self.ai_sides();
        let teams: Vec<usize> =
            Side::BOTH.into_iter().filter(|side| !ai.contains(side)).map(|side| self.roster.active(side).len()).collect();
        let average = teams.iter().sum::<usize>().div_ceil(teams.len().max(1));
        u32::try_from(average).unwrap_or(u32::MAX).max(1)
    }

    /// Ends planning: records each side's standing, then resolves first mover's orders, then the other side's.
    pub(super) fn finish_planning(&mut self, cx: &mut Cx<'_>) {
        for side in Side::BOTH {
            let (troops, spent) = (self.troop_stock(side), self.troops_spent(side));
            self.economy[side].close_turn_record(troops, spent);
            let point = self.trend_point(side);
            self.economy[side].record_trend(point);
        }
        self.resolve(Cursor::for_turn(self.turn.number), cx);
    }

    /// Count-mode reinforcement spawns `side` holds, granted copies included, as its shop shows them.
    fn troop_stock(&self, side: Side) -> u32 {
        let market = self.market(side);
        market
            .catalog
            .items
            .iter()
            .filter_map(|item| match item {
                CatalogItem::Unit(unit) if unit.category == ItemCategory::Reinforcements && !market.balance.is_unlock(unit.category.id()) => {
                    Some(self.economy[side].pool().get(&unit.id).copied().unwrap_or(0).saturating_add(market.granted(unit.id.as_str())))
                }
                _ => None,
            })
            .fold(0, u32::saturating_add)
    }

    /// `side`'s standing now: treasury, reinforcement stock and the rung of every upgrade in its shop.
    pub(crate) fn trend_point(&self, side: Side) -> TrendPoint {
        let market = self.market(side);
        let economy = &self.economy[side];
        let upgrades = market
            .catalog
            .items
            .iter()
            .filter_map(|item| match item {
                CatalogItem::Upgrade(upgrade) => {
                    Some((upgrade.id.clone(), market.effective_rung(upgrade, economy)))
                }
                CatalogItem::Unit(_) => None,
            })
            .collect();
        TrendPoint {
            turn: self.turn.number,
            credits: economy.credits(),
            troops: self.troop_stock(side),
            upgrades,
        }
    }

    /// Credits `side` has spent on reinforcements over the campaign.
    fn troops_spent(&self, side: Side) -> Credits {
        let market = self.market(side);
        market
            .catalog
            .items
            .iter()
            .filter(|item| matches!(item, CatalogItem::Unit(unit) if unit.category == ItemCategory::Reinforcements))
            .fold(Credits::ZERO, |sum, item| sum.plus(self.economy[side].progress(item.id().as_str()).spent))
    }

    /// Resolves the sides left in `cursor`; pauses for a battle, ends the campaign, or ends the turn.
    pub(super) fn resolve(&mut self, mut cursor: Cursor, cx: &mut Cx<'_>) {
        while let Some(side) = cursor.head() {
            if cursor.destroyed_before_move.contains(&side) {
                self.clear_orders(side);
                cursor.advance();
                continue;
            }
            match self.resolve_side(side, cx) {
                Step::Done => cursor.advance(),
                Step::Won(winner) => return self.game_over(winner),
                Step::Battle(fight) => return self.declare_battle(fight, cursor),
            }
        }
        match self.victor() {
            Some(winner) => self.game_over(winner),
            None => self.end_turn(cx),
        }
    }

    /// Resolves one side's orders in ship order until one starts a battle or wins.
    fn resolve_side(&mut self, side: Side, cx: &mut Cx<'_>) -> Step {
        let ships: Vec<ShipId> = self.board.fleet(side).ships().iter().map(|ship| ship.id).collect();
        for ship in ships {
            match self.resolve_ship(side, ship, cx) {
                Step::Done => {}
                other => return other,
            }
        }
        Step::Done
    }

    /// Resolves one ship's order: a plain move, a capture on arrival, or an invasion.
    fn resolve_ship(&mut self, side: Side, ship: ShipId, cx: &mut Cx<'_>) -> Step {
        let Some(row) = self.board.fleet(side).ship(ship) else {
            return Step::Done;
        };
        let (Some(from), Some(to)) = (row.planet.clone(), row.order.clone()) else {
            if row.planet.is_none() {
                self.set_ship_order(side, ship, None);
            }
            return Step::Done;
        };
        if from == to {
            return Step::Done;
        }
        if self.snapshot.galaxy.planet(to.as_str()).is_none() || self.board.side_ship_at(side, to.as_str()) {
            self.set_ship_order(side, ship, None);
            return Step::Done;
        }
        let enemy_ship = self.board.side_ship_at(side.opponent(), to.as_str());
        let enemy_world = self.board.owner(to.as_str()).is_some_and(|owner| owner != side);
        self.jump(side, ship, from, to.clone());
        if enemy_ship || enemy_world {
            return Step::Battle(self.invasion(side, ship, to, enemy_ship, cx));
        }
        if self.capture_neutral(side, &to)
            && let Some(winner) = self.victor() {
                return Step::Won(winner);
            }
        Step::Done
    }

    /// Moves a ship one hyperlane and clears its order.
    fn jump(&mut self, side: Side, ship: ShipId, from: PlanetId, to: PlanetId) {
        if let Some(row) = self.board.fleet_mut(side).ship_mut(ship) {
            row.planet = Some(to.clone());
            row.order = None;
        }
        self.emit(Event::ShipMoved { side, ship, from, to });
    }

    /// The battle an arrival starts: orbit when an enemy ship is there, otherwise a ground fight.
    fn invasion(&mut self, side: Side, ship: ShipId, planet: PlanetId, enemy_ship: bool, cx: &mut Cx<'_>) -> Fight {
        let rules = playable(cx.content, &self.meta.settings, self.meta.hosting.play.is_solo());
        let galaxy = &self.snapshot.galaxy;
        let (stage, battle) = if enemy_ship {
            (Stage::Orbit, orbit_battle(galaxy, planet.as_str(), &rules, cx.content, cx.rng))
        } else {
            (Stage::Ground, ground_battle(galaxy, planet.as_str(), &rules, cx.rng))
        };
        let defender = self.board.owner(planet.as_str()).filter(|owner| *owner != side).unwrap_or(side.opponent());
        Fight { planet, attacker: side, attacker_ship: ship, defender, stage, map: battle.map, mode: battle.mode }
    }

    /// Captures a capturable neutral planet on arrival (no battle; pays the conquer credit); returns true on capture.
    fn capture_neutral(&mut self, side: Side, planet: &PlanetId) -> bool {
        let capturable = self.snapshot.galaxy.planet(planet.as_str()).is_some_and(gc_content::Planet::capturable);
        if !capturable || self.board.owner(planet.as_str()).is_some() {
            return false;
        }
        self.capture(planet, side);
        self.pay_conquest(side, planet);
        true
    }

    /// Hands a planet to `side`.
    pub(super) fn capture(&mut self, planet: &PlanetId, side: Side) {
        let from = self.board.owner(planet.as_str());
        self.board.set_owner(planet, Some(side));
        self.board.mark_conquered(planet);
        self.claim_free_unlocks(side);
        self.emit(Event::PlanetCaptured { planet: planet.clone(), from, to: side });
    }

    /// Unlocks for good every unlock-mode unit a held planet gives `side` for free.
    pub(super) fn claim_free_unlocks(&mut self, side: Side) {
        let free = self.market(side).free_unlocks();
        self.economy[side].claim_unlocks(free);
    }

    /// Pauses resolution for a Kyber battle; open petitions end.
    fn declare_battle(&mut self, fight: Fight, cursor: Cursor) {
        self.fail_petitions();
        self.emit(Event::BattleDeclared { fight: fight.clone() });
        self.turn.phase = Phase::Battle { fight, cursor, host: HostStatus::Starting };
    }

    /// Ends the turn: fail open petitions, pay trade hubs, move respawns on, reset the shop round, and open the next
    /// turn.
    fn end_turn(&mut self, cx: &mut Cx<'_>) {
        self.fail_petitions();
        self.turn.number += 1;
        for side in Side::BOTH {
            self.pay_trade(side);
            self.advance_respawn(side, cx);
        }
        self.begin_planning(cx);
    }

    /// Respawns a side left with no ships, at once or after the setting's wait, and brings back a ship whose wait is
    /// over. A ship still waiting is announced each turn with the turns it has left.
    fn advance_respawn(&mut self, side: Side, cx: &mut Cx<'_>) {
        let (turn, wait) = (self.turn.number, self.meta.settings.gameplay.respawn_turns);
        let faction = self.snapshot.factions[side].id.as_str();
        let galaxy = &self.snapshot.galaxy;
        let fleet = self.board.fleet(side);
        let back = match fleet.waiting() {
            Some(waiting) if turn >= waiting.returns_turn => {
                self.board.return_waiting(side, faction, galaxy, cx.rng, turn).map(|(ship, planet)| (ship, Some(planet)))
            }
            None if fleet.ships().is_empty() && wait == 0 => Some(self.board.respawn(side, faction, galaxy, cx.rng, Some(turn))),
            None if fleet.ships().is_empty() => {
                self.board.hold_respawn(side, faction, galaxy, cx.rng, turn.saturating_add(wait));
                None
            }
            _ => None,
        };
        if let Some((ship, planet)) = back {
            let comeback = self.show_comeback_on_respawn(side, ship);
            self.emit(Event::ShipRespawned { side, ship, planet, comeback });
        } else if let Some(waiting) = self.board.fleet(side).waiting() {
            let (ship, planet) = (waiting.ship, waiting.planet.clone());
            let turns = waiting.returns_turn.saturating_sub(turn);
            self.emit(Event::ShipRespawning { side, ship, planet, turns });
        }
    }

    /// Pays `side` the trade hub credits of every world it owns.
    fn pay_trade(&mut self, side: Side) {
        let credits = self.trade_credits(side);
        self.credit(side, credits, IncomeSource::Trade, None);
    }

    /// Credits per turn from the trade hubs `side` owns; no credit factor applies.
    pub(crate) fn trade_credits(&self, side: Side) -> Credits {
        let units = trade_units(&self.owned_bonuses(side, None), self.snapshot.factions[side].id.as_str());
        Credits::new(self.meta.settings.gameplay.credits(units))
    }

    /// Ends the campaign.
    pub(super) fn game_over(&mut self, winner: Side) {
        self.turn.phase = Phase::GameOver { winner };
        self.emit(Event::CampaignWon { winner });
    }

    /// The side that has met the win condition, if any.
    pub(super) fn victor(&self) -> Option<Side> {
        match self.meta.settings.win_condition {
            WinCondition::Capital => Side::BOTH.into_iter().find(|side| {
                self.snapshot.galaxy.capital_of(side.opponent()).is_some_and(|capital| self.board.owner(capital.id().as_str()) == Some(*side))
            }),
            WinCondition::AllPlanets => {
                let mut owners =
                    self.snapshot.galaxy.planets().iter().filter(|planet| planet.capturable()).map(|planet| self.board.owner(planet.id().as_str()));
                let first = owners.next()??;
                owners.all(|owner| owner == Some(first)).then_some(first)
            }
        }
    }

    /// Drops every planned jump of a side.
    fn clear_orders(&mut self, side: Side) {
        let ids: Vec<ShipId> = self.board.fleet(side).ships().iter().map(|ship| ship.id).collect();
        for ship in ids {
            self.set_ship_order(side, ship, None);
        }
    }

    /// Sets one ship's order.
    fn set_ship_order(&mut self, side: Side, ship: ShipId, order: Option<PlanetId>) {
        if let Some(row) = self.board.fleet_mut(side).ship_mut(ship) {
            row.order = order;
        }
    }
}
