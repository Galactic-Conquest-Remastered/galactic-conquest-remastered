//! Battle outcomes: applying a reported result, surrender, and payouts.

use gc_content::{Payout, PayoutInput, PlanetId, Side, battle_income_percent};

use super::Campaign;
use crate::battle::{Fight, HostStatus, Record, Report, Stage};
use crate::cx::Cx;
use crate::event::{Event, IncomeSource, StockOwner};
use crate::ids::{Credits, PlayerId, ShipId};
use crate::phase::{Cursor, Phase};
use crate::play::Play;
use crate::reject::Reject;
use crate::roster::Role;

impl Campaign {
    /// Records the battle server's status for the current fight.
    pub(super) fn set_battle_host(&mut self, status: HostStatus) -> Result<(), Reject> {
        let Phase::Battle { host, .. } = &mut self.turn.phase else { return Err(Reject::NoBattle) };
        *host = status;
        Ok(())
    }

    /// Applies a battle result reported by the plugin, the host, or the debug auto-resolver.
    pub(super) fn report_battle(&mut self, winner: Side, report: &Report, cx: &mut Cx<'_>) -> Result<(), Reject> {
        let Phase::Battle { fight, .. } = &self.turn.phase else { return Err(Reject::NoBattle) };
        if report.fight.is_some_and(|key| Some(key) != u32::try_from(self.stats.history().len()).ok()) {
            return Err(Reject::NoBattle);
        }
        if !fight.involves(winner) {
            return Err(Reject::NotAParticipant);
        }
        if report.duration_seconds.is_some_and(|seconds| !seconds.is_finite() || seconds < 0.0) {
            return Err(Reject::BadReport);
        }
        let report = self.known_players_only(report);
        self.settle(winner, &report, true, cx);
        Ok(())
    }

    /// Gives the current battle to the other side: the singleplayer's player, a co-op commander while nobody else is
    /// in the match, or with battle cheats on anyone whose side is fighting it.
    pub(super) fn surrender(&mut self, player: PlayerId, cx: &mut Cx<'_>) -> Result<(), Reject> {
        if !self.meta.settings.battle_cheats {
            match self.play() {
                Play::Pvp => return Err(Reject::NotSingleplayer),
                Play::Coop => self.check_lone_commander(player)?,
                Play::Singleplayer => {}
            }
        }
        let side = self.fighting_side(player)?;
        self.settle(side.opponent(), &Report::default(), false, cx);
        Ok(())
    }

    /// Debug: gives the current battle to `player`'s side, with battle cheats on.
    pub(super) fn win_battle(&mut self, player: PlayerId, cx: &mut Cx<'_>) -> Result<(), Reject> {
        if !self.meta.settings.battle_cheats {
            return Err(Reject::CheatsOff);
        }
        let side = self.fighting_side(player)?;
        self.settle(side, &Report::default(), false, cx);
        Ok(())
    }

    /// The side `player` plays for in the current battle.
    fn fighting_side(&self, player: PlayerId) -> Result<Side, Reject> {
        let Phase::Battle { fight, .. } = &self.turn.phase else { return Err(Reject::NoBattle) };
        let seat = self.roster.get(player).ok_or(Reject::UnknownPlayer)?;
        let side = seat.side.filter(|_| seat.role == Role::Player).ok_or(Reject::NotOnSide)?;
        if !fight.involves(side) {
            return Err(Reject::NotAParticipant);
        }
        Ok(side)
    }

    /// Refuses unless `player` commands their side and no other seat is connected.
    fn check_lone_commander(&self, player: PlayerId) -> Result<(), Reject> {
        if !Side::BOTH.iter().any(|side| self.offices[*side].is_commander(player)) {
            return Err(Reject::NotCommander);
        }
        if self.roster.iter().any(|(id, seat)| id != player && seat.connected) {
            return Err(Reject::NotAlone);
        }
        Ok(())
    }

    /// Drops stat rows for seats that are not in the campaign.
    fn known_players_only(&self, report: &Report) -> Report {
        let mut report = report.clone();
        report.players.retain(|row| self.roster.contains(row.player));
        report
    }

    /// Applies the outcome, pays the loser, records the battle, counts loss streaks, and resumes resolution (or ends the campaign).
    pub(super) fn settle(&mut self, winner: Side, report: &Report, count_stock: bool, cx: &mut Cx<'_>) {
        let Phase::Battle { fight, mut cursor, .. } = std::mem::replace(&mut self.turn.phase, Phase::Lobby) else { return };
        match fight.stage {
            Stage::Orbit => self.settle_orbit(&fight, winner, &mut cursor),
            Stage::Ground => self.settle_ground(&fight, winner, &mut cursor),
        }
        self.pay_loss(&fight, winner);
        if count_stock {
            self.consume_stock(report);
        }
        self.stats.add_battle(&report.players, winner, &self.roster);
        self.stats.record(Record::new(fight.clone(), winner, report));
        self.emit(Event::BattleEnded { fight: fight.clone(), winner });
        self.count_streaks(&fight.planet, winner);
        if let Some(campaign_winner) = self.victor() {
            return self.game_over(campaign_winner);
        }
        cursor.advance();
        self.resolve(cursor, cx);
    }

    /// One Supremacy fight decides the world: the attacker wins it (destroying defending ships and taking
    /// a capturable world, paid the capture reward when it was enemy-owned or the conquer credit when neutral),
    /// or loses its ship (the defender holding its own world earns the defence share of a capture).
    /// Non-capturable waypoints and fights that do not change ownership pay the winner the win reward.
    fn settle_orbit(&mut self, fight: &Fight, winner: Side, cursor: &mut Cursor) {
        let capturable = self.snapshot.galaxy.planet(fight.planet.as_str()).is_some_and(gc_content::Planet::capturable);
        let previous = self.board.owner(fight.planet.as_str());
        if winner != fight.attacker {
            if capturable && previous == Some(fight.defender) {
                self.pay_hold(fight);
            } else {
                self.pay_win(fight, fight.defender);
            }
            return self.destroy(fight.attacker, fight.attacker_ship, fight, cursor);
        }
        let defenders: Vec<ShipId> = self
            .board
            .fleet(fight.defender)
            .ships()
            .iter()
            .filter(|ship| ship.planet.as_ref() == Some(&fight.planet))
            .map(|ship| ship.id)
            .collect();
        for ship in defenders {
            self.destroy(fight.defender, ship, fight, cursor);
        }
        if !capturable || previous == Some(fight.attacker) {
            self.pay_win(fight, fight.attacker);
        } else {
            self.capture(&fight.planet, fight.attacker);
            if previous.is_some() {
                self.pay_win(fight, fight.attacker);
            } else {
                self.pay_conquest(fight.attacker, &fight.planet);
            }
        }
    }

    /// A ground win takes the world and pays the attacker the capture reward.
    /// A held world destroys the attacking ship and pays the defender the defence share.
    fn settle_ground(&mut self, fight: &Fight, winner: Side, cursor: &mut Cursor) {
        if winner == fight.attacker {
            self.capture(&fight.planet, fight.attacker);
            self.pay_win(fight, fight.attacker);
        } else {
            self.destroy(fight.attacker, fight.attacker_ship, fight, cursor);
            self.pay_hold(fight);
        }
    }

    /// Destroys a ship at the fight; a waiting side that loses its ordered (moving) ship this way makes no move this turn.
    fn destroy(&mut self, side: Side, ship: ShipId, fight: &Fight, cursor: &mut Cursor) {
        let moving = self.board.fleet(side).ship(ship).is_some_and(|row| row.order.is_some());
        if !self.board.destroy(side, ship, &fight.planet) {
            return;
        }
        if moving && cursor.waiting(side) && !cursor.destroyed_before_move.contains(&side) {
            cursor.destroyed_before_move.push(side);
        }
        self.emit(Event::ShipDestroyed { side, ship, planet: fight.planet.clone() });
    }

    /// The battle's payout with `winner` as the winning side: each side's prices, the planet's multipliers,
    /// and each side's owned battle income, bonuses counted after any capture.
    fn payout(&self, fight: &Fight, winner: Side) -> Payout {
        let balance = &self.meta.settings.gameplay;
        let planet = self.snapshot.galaxy.planet(fight.planet.as_str());
        let own = self.snapshot.factions[winner].id.as_str();
        let enemy = self.snapshot.factions[winner.opponent()].id.as_str();
        let capturable = planet.is_some_and(gc_content::Planet::capturable);
        let (win_multiplier, loss_multiplier) = if capturable {
            (planet.map_or(0.0, gc_content::Planet::win_multiplier), planet.map_or(0.0, gc_content::Planet::loss_multiplier))
        } else {
            // Waypoints use standard win/loss rewards (1.0x multiplier) for ship v ship battles.
            (1.0, 1.0)
        };
        let input = PayoutInput {
            win_multiplier,
            loss_multiplier,
            winner_bonus_percent: self.owned_payout_percent(winner),
            loser_bonus_percent: self.owned_payout_percent(winner.opponent()),
        };
        Payout::compute(&balance.prices_for(own, Some(enemy)), &balance.prices_for(enemy, Some(own)), input)
    }

    /// Pays the winner the capture reward (planet multiplier, or 1.0 on waypoints).
    fn pay_win(&mut self, fight: &Fight, winner: Side) {
        let credits = self.payout(fight, winner).winner;
        self.earn(winner, credits, IncomeSource::Captured, &fight.planet);
    }

    /// Pays the side that lost a battle, attacking or defending, its loss reward.
    fn pay_loss(&mut self, fight: &Fight, winner: Side) {
        let credits = self.payout(fight, winner).loser;
        self.earn(winner.opponent(), credits, IncomeSource::AttackLost, &fight.planet);
    }

    /// Pays the defender its defence share of the capture payout for holding its world; a share of 0 pays nothing.
    fn pay_hold(&mut self, fight: &Fight) {
        let credits = self.payout(fight, fight.defender).held;
        self.earn(fight.defender, credits, IncomeSource::Defended, &fight.planet);
    }

    /// Credits `side` earns for taking a neutral world: the conquer percent of its win reward, with no
    /// planet multiplier, owned-world bonus, or credit percent.
    pub(crate) fn conquest_credits(&self, side: Side) -> Credits {
        let balance = &self.meta.settings.gameplay;
        let own = self.snapshot.factions[side].id.as_str();
        let enemy = self.snapshot.factions[side.opponent()].id.as_str();
        Credits::new(balance.prices_for(own, Some(enemy)).conquer_credits())
    }

    /// Pays `side` for taking the neutral world `planet`.
    pub(super) fn pay_conquest(&mut self, side: Side, planet: &PlanetId) {
        let credits = self.conquest_credits(side);
        self.credit(side, credits, IncomeSource::Conquered, Some(planet.clone()));
    }

    /// Adds battle credits from `planet` to a side's treasury, scaled by its credit percent (rounded down).
    fn earn(&mut self, side: Side, credits: u64, source: IncomeSource, planet: &PlanetId) {
        let percent = self.credit_percent(side);
        self.credit(
            side,
            Credits::new(credits.saturating_mul(percent) / 100),
            source,
            Some(planet.clone()),
        );
    }

    /// Adds `amount` to a side's treasury and reports where it came from; nothing happens for zero.
    pub(super) fn credit(
        &mut self,
        side: Side,
        amount: Credits,
        source: IncomeSource,
        planet: Option<PlanetId>,
    ) {
        if amount == Credits::ZERO {
            return;
        }
        self.economy[side].earn(amount);
        self.emit(Event::CreditsEarned {
            side,
            amount,
            source,
            planet,
        });
    }

    /// Combined battle income percent from every world `side` owns.
    fn owned_payout_percent(&self, side: Side) -> f64 {
        f64::from(battle_income_percent(&self.owned_bonuses(side, None), self.snapshot.factions[side].id.as_str()))
    }

    /// Spends stock and bot quota that died in the battle and reports each loss; unlimited unlock-mode items are not
    /// counted down.
    fn consume_stock(&mut self, report: &Report) {
        for side in Side::BOTH {
            for (item, count) in &report.used[side] {
                let unlimited = match self.snapshot.catalogs[side].find(item) {
                    Some(crate::snapshot::CatalogItem::Unit(unit)) => self.market(side).unlimited(unit, &self.economy[side]),
                    _ => false,
                };
                if !unlimited {
                    let lost = self.economy[side].consume(item, *count);
                    self.report_loss(side, StockOwner::Players, item, lost);
                }
            }
            for (item, count) in &report.bot_used[side] {
                let lost = self.economy[side].consume_bots(item, *count);
                self.report_loss(side, StockOwner::Bots, item, lost);
            }
        }
    }

    /// Reports the spawns of one unit a battle took from a side's stock; nothing happens for zero.
    fn report_loss(&mut self, side: Side, owner: StockOwner, item: &str, count: u32) {
        let Some(unit) = self.snapshot.catalogs[side].find(item).filter(|_| count > 0) else { return };
        let event = Event::StockLost { side, owner, item: unit.id().clone(), name: unit.name().to_owned(), count };
        self.emit(event);
    }
}
