//! Reward previews: bonus rows with credit amounts and attack payouts per planet.

use gc_content::{Bonus, ItemCategory, Payout, PayoutInput, Planet, Side, Slug, battle_income_percent};
use serde::Serialize;

use crate::campaign::Campaign;
use crate::ids::Credits;
use crate::snapshot::CatalogItem;

/// One bonus row as the planet card shows it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "type", rename_all = "kebab-case", rename_all_fields = "camelCase")]
pub enum BonusView {
    /// Battle income: a percent added to every ground battle payout the owner earns.
    BattleIncome {
        /// Percent added.
        percent: u32,
        /// What the percent adds to a base win on this world.
        credits: Credits,
        /// Faction scope.
        factions: Option<Vec<Slug>>,
    },
    /// Shipyard: cheaper ships and a respawn site for the owner's last ship.
    Shipyard {
        /// Percent off every ship.
        percent: u32,
        /// Faction scope.
        factions: Option<Vec<Slug>>,
    },
    /// Trade hub: credits paid to the owner at the end of every turn.
    TradeHub {
        /// Credits per turn.
        credits: Credits,
        /// Faction scope.
        factions: Option<Vec<Slug>>,
    },
    /// Recruitment center: bigger packs of one unit.
    RecruitmentCenter {
        /// Unit id.
        item_id: Slug,
        /// Unit name.
        item_name: String,
        /// Percent added to the pack size, or with `in_percent` unset the flat extra spawns per pack.
        amount: u32,
        /// True when `amount` is a percent.
        in_percent: bool,
        /// Faction scope.
        factions: Option<Vec<Slug>>,
    },
    /// Shop discount for the owner.
    ShopDiscount {
        /// Item id.
        item_id: Slug,
        /// Item name.
        item_name: String,
        /// Percent off.
        percent: u32,
        /// Faction scope.
        factions: Option<Vec<Slug>>,
    },
    /// Unlocks a shop row for the owner.
    Unlock {
        /// Item id.
        item_id: Slug,
        /// Item name.
        item_name: String,
        /// True when holding the planet also unlocks the unit for good (free flag on an unlock-mode unit).
        free: bool,
        /// Faction scope.
        factions: Option<Vec<Slug>>,
    },
    /// Free packs, copies or rungs for the owner.
    Grant {
        /// Item id.
        item_id: Slug,
        /// Item name.
        item_name: String,
        /// Packs when `in_packs`, else copies or rungs.
        qty: u32,
        /// True for a unit sold in packs whose grant counts packs.
        in_packs: bool,
        /// Faction scope.
        factions: Option<Vec<Slug>>,
    },
}

impl BonusView {
    /// The faction scope; `None` means every faction.
    #[must_use]
    pub fn factions(&self) -> Option<&[Slug]> {
        match self {
            BonusView::BattleIncome { factions, .. }
            | BonusView::Shipyard { factions, .. }
            | BonusView::TradeHub { factions, .. }
            | BonusView::RecruitmentCenter { factions, .. }
            | BonusView::ShopDiscount { factions, .. }
            | BonusView::Unlock { factions, .. }
            | BonusView::Grant { factions, .. } => factions.as_deref(),
        }
    }
}

impl Campaign {
    /// A planet's bonus rows with credits and item names; waypoints have none.
    /// Grants the viewer's side can never get (another faction's, or held since the start) are left out.
    /// Grants and recruitment centers of units in an unlock-mode category do nothing, so they are left out too.
    /// A bonus about a shop item neither side can buy (another faction's unit) is left out as well.
    pub(super) fn bonus_views(&self, planet: &Planet, viewer: Option<Side>) -> Vec<BonusView> {
        if !planet.capturable() {
            return Vec::new();
        }
        let balance = &self.meta().settings.gameplay;
        let win_base = balance.win_reward * planet.win_multiplier() * balance.scale;
        let credits = |percent: f64| Credits::new(balance.percent_of(win_base, percent));
        planet
            .bonuses()
            .iter()
            .filter(|bonus| self.item_sold(bonus))
            .filter(|bonus| match bonus {
                Bonus::Grant { item, .. } => {
                    !self.unlock_mode_unit(item) && viewer.is_none_or(|side| self.grant_reachable(planet, bonus, side))
                }
                Bonus::RecruitmentCenter { item, .. } => !self.unlock_mode_unit(item),
                _ => true,
            })
            .map(|bonus| {
                let factions = bonus.factions().map(<[Slug]>::to_vec);
                match bonus {
                    Bonus::BattleIncome { percent, .. } => {
                        BonusView::BattleIncome { percent: *percent, credits: credits(f64::from(*percent)), factions }
                    }
                    Bonus::Shipyard { percent, .. } => BonusView::Shipyard { percent: (*percent).min(100), factions },
                    Bonus::TradeHub { units, .. } => BonusView::TradeHub { credits: Credits::new(balance.credits(*units)), factions },
                    Bonus::RecruitmentCenter { item, percent, amount, .. } => BonusView::RecruitmentCenter {
                        item_id: item.clone(),
                        item_name: self.item_name(item),
                        amount: percent.or(*amount).unwrap_or(0),
                        in_percent: percent.is_some(),
                        factions,
                    },
                    Bonus::ShopDiscount { item, percent, .. } => {
                        BonusView::ShopDiscount { item_id: item.clone(), item_name: self.item_name(item), percent: (*percent).min(100), factions }
                    }
                    Bonus::Unlock { item, free, .. } => BonusView::Unlock {
                        item_id: item.clone(),
                        item_name: self.item_name(item),
                        free: *free && self.unlock_mode_unit(item),
                        factions,
                    },
                    Bonus::Grant { item, packs, qty, .. } => {
                        let in_packs = packs.is_some() && self.sold_in_packs(item);
                        BonusView::Grant {
                            item_id: item.clone(),
                            item_name: self.item_name(item),
                            qty: packs.or(*qty).unwrap_or(1),
                            in_packs,
                            factions,
                        }
                    }
                }
            })
            .collect()
    }

    /// True when `side` gets or could still get a grant row: it applies to the side's faction, its item is in the side's shop,
    /// and the planet is not one the side has held since the start.
    fn grant_reachable(&self, planet: &Planet, grant: &Bonus, side: Side) -> bool {
        let Bonus::Grant { item, .. } = grant else {
            return true;
        };
        let id = planet.id().as_str();
        let held_from_start = self.board().owner(id) == Some(side) && !self.board().was_conquered(id);
        let in_shop = self.snapshot().catalogs[side].find(item.as_str()).is_some();
        grant.applies_to(self.snapshot().factions[side].id.as_str()) && in_shop && !held_from_start
    }

    /// True unless `bonus` is about a shop item that neither side's catalog has.
    fn item_sold(&self, bonus: &Bonus) -> bool {
        if let Bonus::Grant { item, .. } | Bonus::RecruitmentCenter { item, .. } | Bonus::ShopDiscount { item, .. } | Bonus::Unlock { item, .. } = bonus {
            Side::BOTH.iter().any(|side| self.snapshot().catalogs[*side].find(item.as_str()).is_some())
        } else {
            true
        }
    }

    /// True when either side's catalog has `item` as a unit in an unlock-mode category.
    fn unlock_mode_unit(&self, item: &Slug) -> bool {
        let balance = &self.meta().settings.gameplay;
        Side::BOTH.iter().any(|side| {
            matches!(self.snapshot().catalogs[*side].find(item.as_str()), Some(CatalogItem::Unit(unit)) if balance.is_unlock(unit.category.id()))
        })
    }

    /// True when either side's catalog sells `item` in packs of more than one: a counted reinforcement or vehicle.
    fn sold_in_packs(&self, item: &Slug) -> bool {
        let balance = &self.meta().settings.gameplay;
        Side::BOTH.iter().any(|side| {
            matches!(self.snapshot().catalogs[*side].find(item.as_str()), Some(CatalogItem::Unit(unit))
                if ItemCategory::has_bot_quota(unit.category.id()) && !balance.is_unlock(unit.category.id()))
        })
    }

    /// A shop item's name from either side's catalog, else its id.
    fn item_name(&self, item: &Slug) -> String {
        Side::BOTH
            .iter()
            .find_map(|side| self.snapshot().catalogs[*side].find(item.as_str()).map(|row| row.name().to_owned()))
            .unwrap_or_else(|| item.to_string())
    }

    /// What `attacker` earns by capturing, or failing to capture, an owned capturable planet.
    pub(super) fn attack_payout(&self, planet: &str, attacker: Side) -> (Credits, Credits) {
        let galaxy = &self.snapshot().galaxy;
        let Some(row) = galaxy.planet(planet).filter(|row| row.capturable() && self.board().owner(planet).is_some()) else {
            return (Credits::ZERO, Credits::ZERO);
        };
        let balance = &self.meta().settings.gameplay;
        let own = self.snapshot().factions[attacker].id.as_str();
        let enemy = self.snapshot().factions[attacker.opponent()].id.as_str();
        let base = PayoutInput {
            win_multiplier: row.win_multiplier(),
            loss_multiplier: row.loss_multiplier(),
            winner_bonus_percent: 0.0,
            loser_bonus_percent: 0.0,
        };
        let attacker_prices = balance.prices_for(own, Some(enemy));
        let defender_prices = balance.prices_for(enemy, Some(own));
        let win = Payout::compute(
            &attacker_prices,
            &defender_prices,
            PayoutInput { winner_bonus_percent: self.payout_percent_with(attacker, Some(planet)), ..base },
        )
        .winner;
        let loss = Payout::compute(
            &defender_prices,
            &attacker_prices,
            PayoutInput { loser_bonus_percent: self.payout_percent_with(attacker, None), ..base },
        )
        .loser;
        (Credits::new(win), Credits::new(loss))
    }

    /// What `holder` earns by holding its capturable planet against an attack: its defence share of a capture.
    pub(super) fn defend_payout(&self, planet: &str, holder: Side) -> Credits {
        let Some(row) = self.snapshot().galaxy.planet(planet).filter(|row| row.capturable()) else {
            return Credits::ZERO;
        };
        let balance = &self.meta().settings.gameplay;
        let own = self.snapshot().factions[holder].id.as_str();
        let enemy = self.snapshot().factions[holder.opponent()].id.as_str();
        let input = PayoutInput {
            win_multiplier: row.win_multiplier(),
            loss_multiplier: row.loss_multiplier(),
            winner_bonus_percent: self.payout_percent_with(holder, None),
            loser_bonus_percent: 0.0,
        };
        Credits::new(Payout::compute(&balance.prices_for(own, Some(enemy)), &balance.prices_for(enemy, Some(own)), input).held)
    }

    /// Battle income percent of every world `side` owns, counting `captured` as owned too.
    fn payout_percent_with(&self, side: Side, captured: Option<&str>) -> f64 {
        f64::from(battle_income_percent(&self.owned_bonuses(side, captured), self.snapshot().factions[side].id.as_str()))
    }
}
