//! Battle outcomes: applying a reported result, surrender, and payouts.

use gc_content::{Payout, PayoutInput, PlanetId, Prices, Side, battle_income_percent};

use super::Campaign;
use crate::battle::{Fight, HostStatus, Record, Report, Stage};
use crate::cx::Cx;
use crate::event::{Event, IncomeSource};
use crate::ids::{Credits, PlayerId, ShipId};
use crate::phase::{Cursor, Phase};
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

    /// Gives the current battle to the AI opponent (singleplayer only).
    pub(super) fn surrender(&mut self, player: PlayerId, cx: &mut Cx<'_>) -> Result<(), Reject> {
        if !self.meta.hosting.singleplayer {
            return Err(Reject::NotSingleplayer);
        }
        let Phase::Battle { fight, .. } = &self.turn.phase else { return Err(Reject::NoBattle) };
        let seat = self.roster.get(player).ok_or(Reject::UnknownPlayer)?;
        let side = seat.side.filter(|_| seat.role == Role::Player).ok_or(Reject::NotOnSide)?;
        if !fight.involves(side) {
            return Err(Reject::NotAParticipant);
        }
        self.settle(side.opponent(), &Report::default(), false, cx);
        Ok(())
    }

    /// The winner the debug auto-resolver gives a fight: the host's side, else a human side against the
    /// AI, else the attacker.
    #[must_use]
    pub fn debug_winner(&self, fight: &Fight) -> Side {
        let host_side = self.meta.host.and_then(|host| self.roster.get(host)).and_then(|player| player.side);
        if let Some(side) = host_side.filter(|side| fight.involves(*side)) {
            return side;
        }
        let ai = self.ai_sides();
        [fight.attacker, fight.defender].into_iter().find(|side| !ai.is_empty() && !ai.contains(side)).unwrap_or(fight.attacker)
    }

    /// Drops stat rows for seats that are not in the campaign.
    fn known_players_only(&self, report: &Report) -> Report {
        let mut report = report.clone();
        report.players.retain(|row| self.roster.contains(row.player));
        report
    }

    /// Applies the outcome, records it, and resumes resolution (or ends the campaign).
    pub(super) fn settle(&mut self, winner: Side, report: &Report, count_stock: bool, cx: &mut Cx<'_>) {
        let Phase::Battle { fight, mut cursor, .. } = std::mem::replace(&mut self.turn.phase, Phase::Lobby) else { return };
        match fight.stage {
            Stage::Orbit => self.settle_orbit(&fight, winner, &mut cursor),
            Stage::Ground => self.settle_ground(&fight, winner, &mut cursor),
        }
        if count_stock {
            self.consume_stock(report);
        }
        self.stats.add_battle(&report.players, winner, &self.roster);
        self.stats.record(Record::new(fight.clone(), winner, report));
        self.emit(Event::BattleEnded { fight, winner });
        if let Some(campaign_winner) = self.victor() {
            return self.game_over(campaign_winner);
        }
        cursor.advance();
        self.resolve(cursor, cx);
    }

    /// One Supremacy fight decides the world: the attacker wins it (destroying defending ships and taking
    /// a capturable world, paid the ground win when it was enemy-owned or the conquer credit when neutral),
    /// or loses its ship (the defender holding its own world earns the defender bonus).
    fn settle_orbit(&mut self, fight: &Fight, winner: Side, cursor: &mut Cursor) {
        if winner != fight.attacker {
            if self.board.owner(fight.planet.as_str()) == Some(fight.defender) {
                self.pay_defense(fight);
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
        let capturable = self.snapshot.galaxy.planet(fight.planet.as_str()).is_some_and(gc_content::Planet::capturable);
        let previous = self.board.owner(fight.planet.as_str());
        if capturable && previous != Some(fight.attacker) {
            self.capture(&fight.planet, fight.attacker);
            if previous.is_some() {
                self.pay_attack_win(fight);
            } else {
                self.pay_conquest(fight.attacker, &fight.planet);
            }
        }
    }

    /// A ground win takes the world and pays the attacker the win; the defender gets nothing for losing it.
    /// A held world destroys the attacking ship, pays the attacker the loss reward and the defender the defender bonus.
    fn settle_ground(&mut self, fight: &Fight, winner: Side, cursor: &mut Cursor) {
        if winner == fight.attacker {
            self.capture(&fight.planet, fight.attacker);
            self.pay_attack_win(fight);
        } else {
            self.destroy(fight.attacker, fight.attacker_ship, fight, cursor);
            self.pay_attack_loss(fight);
            self.pay_defense(fight);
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

    /// The attacker's and defender's prices and the planet's payout input, bonuses counted after any capture.
    fn battle_terms(&self, fight: &Fight) -> (Prices<'_>, Prices<'_>, PayoutInput) {
        let balance = &self.meta.settings.gameplay;
        let planet = self.snapshot.galaxy.planet(fight.planet.as_str());
        let attacker = self.snapshot.factions[fight.attacker].id.as_str();
        let defender = self.snapshot.factions[fight.defender].id.as_str();
        let input = PayoutInput {
            win_multiplier: planet.map_or(0.0, gc_content::Planet::win_multiplier),
            loss_multiplier: planet.map_or(0.0, gc_content::Planet::loss_multiplier),
            winner_bonus_percent: self.owned_payout_percent(fight.attacker),
            loser_bonus_percent: self.owned_payout_percent(fight.attacker),
        };
        (balance.prices_for(attacker, Some(defender)), balance.prices_for(defender, Some(attacker)), input)
    }

    /// Pays the attacker the win reward for taking an enemy world.
    fn pay_attack_win(&mut self, fight: &Fight) {
        let (attacker, defender, input) = self.battle_terms(fight);
        let credits = Payout::compute(&attacker, &defender, input).winner;
        self.earn(
            fight.attacker,
            credits,
            IncomeSource::Captured,
            &fight.planet,
        );
    }

    /// Pays the attacker the loss reward for a failed ground attack.
    fn pay_attack_loss(&mut self, fight: &Fight) {
        let (attacker, defender, input) = self.battle_terms(fight);
        let credits = Payout::compute(&defender, &attacker, input).loser;
        self.earn(
            fight.attacker,
            credits,
            IncomeSource::AttackLost,
            &fight.planet,
        );
    }

    /// Pays the defender the flat defender bonus for holding its world.
    fn pay_defense(&mut self, fight: &Fight) {
        let (_, defender, _) = self.battle_terms(fight);
        let credits = Payout::defense(&defender);
        self.earn(
            fight.defender,
            credits,
            IncomeSource::Defended,
            &fight.planet,
        );
    }

    /// Credits `side` earns for taking a neutral world: the conquer percent of its win reward, with no
    /// planet multiplier, owned-world bonus, or credit factor.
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

    /// Adds battle credits from `planet` to a side's treasury, multiplied by its credit factor.
    fn earn(&mut self, side: Side, credits: u64, source: IncomeSource, planet: &PlanetId) {
        let factor = self.credit_factor(side);
        self.credit(
            side,
            Credits::new(credits.saturating_mul(factor)),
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

    /// Spends stock and bot quota that died in the battle; unlimited unlock-mode items are not counted down.
    fn consume_stock(&mut self, report: &Report) {
        for side in Side::BOTH {
            for (item, count) in &report.bot_used[side] {
                self.economy[side].consume_bots(item, *count);
            }
            for (item, count) in &report.used[side] {
                let unlimited = match self.snapshot.catalogs[side].find(item) {
                    Some(crate::snapshot::CatalogItem::Unit(unit)) => self.market(side).unlimited(unit, &self.economy[side]),
                    _ => false,
                };
                if !unlimited {
                    self.economy[side].consume(item, *count);
                }
            }
        }
    }
}
