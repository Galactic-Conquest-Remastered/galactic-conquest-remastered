//! Credit math: unit-to-credit rounding, layered item and upgrade costs, payouts, and pack sizes.

use std::collections::BTreeMap;

use super::{Balance, CategoryCostOverride, CategoryCosts, EconomyOverride, ModCosts, RoundingMode, SpawnMode, Step};
use crate::faction::{ItemCategory, RequiredMod};

/// Tolerance that keeps float noise from pushing an exact step over a rounding boundary.
const ROUNDING_EPSILON: f64 = 1e-9;

impl Balance {
    /// Credits for `units`, rounded once; zero and non-finite units cost nothing.
    #[must_use]
    pub fn credits(&self, units: f64) -> u64 {
        if !units.is_finite() || units == 0.0 {
            return 0;
        }
        self.round_credits(units * self.scale)
    }

    /// Rounds a credit amount with the configured step and mode; a positive amount stays at least one step.
    ///
    /// Negative and non-finite amounts round to 0: credits are never negative.
    #[must_use]
    #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "rounded, non-negative, far below 2^53")]
    pub fn round_credits(&self, credits: f64) -> u64 {
        if !credits.is_finite() || credits <= 0.0 {
            return 0;
        }
        let step = self.step_for(credits);
        let ratio = credits / step;
        let steps = match self.rounding.mode {
            RoundingMode::Up => (ratio - ROUNDING_EPSILON).ceil(),
            RoundingMode::Down => (ratio + ROUNDING_EPSILON).floor(),
            RoundingMode::Nearest => (ratio + 0.5).floor(),
        };
        let rounded = steps * step;
        (if rounded == 0.0 { step } else { rounded }) as u64
    }

    /// A shop price after `percent` off, cut from the exact price and rounded once.
    ///
    /// A zero base or no discount keeps the listed `base`; a full discount still costs one rounding step.
    #[must_use]
    #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "steps are small positive integers")]
    pub fn discounted_price(&self, base: u64, exact: f64, percent: u32) -> u64 {
        if base == 0 || percent == 0 {
            return base;
        }
        let discounted = exact * f64::from(100 - percent.min(100)) / 100.0;
        if discounted <= 0.0 { self.step_for(0.0) as u64 } else { self.round_credits(discounted) }
    }

    /// The rounding step for one positive amount.
    #[expect(clippy::cast_precision_loss, reason = "steps are small integers")]
    fn step_for(&self, credits: f64) -> f64 {
        match self.rounding.step {
            Step::Fixed(step) => step as f64,
            Step::Magnitude if credits < 100.0 => 1.0,
            Step::Magnitude => {
                let mut step = 10.0;
                while credits >= step * 100.0 {
                    step *= 10.0;
                }
                step
            }
        }
    }

    /// A percent of an exact credit amount, rounded once; positive results stay at least one step.
    #[must_use]
    pub fn percent_of(&self, credits: f64, percent: f64) -> u64 {
        if credits <= 0.0 || percent <= 0.0 {
            return 0;
        }
        self.round_credits(credits * percent / 100.0)
    }

    /// Price lookups for `faction` playing against `enemy` (matchup > faction default > global).
    #[must_use]
    pub fn prices_for<'a>(&'a self, faction: &'a str, enemy: Option<&'a str>) -> Prices<'a> {
        Prices { balance: self, faction, enemy, mods: &[] }
    }

    /// The spawn mode of a shop category; upgrades and unknown categories count.
    #[must_use]
    pub fn spawn_mode(&self, category: &str) -> SpawnMode {
        match ItemCategory::from_id(category) {
            Some(ItemCategory::Reinforcements) => self.modes.reinforcement,
            Some(ItemCategory::Vehicles) => self.modes.vehicle,
            Some(ItemCategory::Heroes) => self.modes.hero,
            None => SpawnMode::Count,
        }
    }

    /// True when a category is a one-time side-wide unlock.
    #[must_use]
    pub fn is_unlock(&self, category: &str) -> bool {
        self.spawn_mode(category) == SpawnMode::Unlock
    }

    /// Spawns granted per purchase in a category; heroes and unlock-mode categories are always 1.
    #[must_use]
    pub fn pack_size(&self, category: &str, players_per_side: u32) -> u32 {
        if category == ItemCategory::Heroes.id() || self.is_unlock(category) {
            return 1;
        }
        match ItemCategory::from_id(category) {
            Some(ItemCategory::Reinforcements) => self.pack_scaling.reinforcements.size(players_per_side),
            Some(ItemCategory::Vehicles) => self.pack_scaling.vehicles.size(players_per_side),
            _ => 1,
        }
    }

    /// Bot spawns granted per purchase in a category, or `None` when bots get no pack there (heroes, upgrades, and
    /// unlock-mode categories).
    #[must_use]
    pub fn bot_pack_size(&self, category: &str) -> Option<u32> {
        if self.is_unlock(category) {
            return None;
        }
        match ItemCategory::from_id(category) {
            Some(ItemCategory::Reinforcements) => Some(self.pack_scaling.bots.reinforcements.max(1)),
            Some(ItemCategory::Vehicles) => Some(self.pack_scaling.bots.vehicles.max(1)),
            _ => None,
        }
    }
}

/// Which price tables a unit cost is read from.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CostTable {
    /// Count-mode stock prices (`itemCosts`, `categoryDefaults`).
    Stock,
    /// Unlock-mode prices (`unlockCosts`, `unlockCategoryDefaults`).
    Unlock,
}

impl CostTable {
    /// The flat item table of the balance.
    fn flat(self, balance: &Balance) -> &BTreeMap<String, f64> {
        match self {
            Self::Stock => &balance.item_costs,
            Self::Unlock => &balance.unlock_costs,
        }
    }

    /// The global category fallbacks.
    fn global_categories(self, balance: &Balance) -> &CategoryCosts {
        match self {
            Self::Stock => &balance.category_defaults,
            Self::Unlock => &balance.unlock_category_defaults,
        }
    }

    /// One override layer's item table.
    fn layer_items(self, layer: &EconomyOverride) -> Option<&BTreeMap<String, f64>> {
        match self {
            Self::Stock => layer.item_costs.as_ref(),
            Self::Unlock => layer.unlock_costs.as_ref(),
        }
    }

    /// One override layer's category fallbacks.
    fn layer_categories(self, layer: &EconomyOverride) -> Option<CategoryCostOverride> {
        match self {
            Self::Stock => layer.category_defaults,
            Self::Unlock => layer.unlock_category_defaults,
        }
    }

    /// One mod's item table.
    fn mod_items(self, costs: &ModCosts) -> &BTreeMap<String, f64> {
        match self {
            Self::Stock => &costs.item_costs,
            Self::Unlock => &costs.unlock_costs,
        }
    }
}

/// Cost lookups for one faction and its opponent, layered matchup > faction default > global.
#[derive(Debug, Clone, Copy)]
pub struct Prices<'a> {
    balance: &'a Balance,
    faction: &'a str,
    enemy: Option<&'a str>,
    mods: &'a [RequiredMod],
}

impl<'a> Prices<'a> {
    /// The same lookups for a campaign running `mods`, whose default item prices replace the flat item tables.
    #[must_use]
    pub fn with_mods(self, mods: &'a [RequiredMod]) -> Self {
        Self { mods, ..self }
    }

    /// The balance the prices come from.
    #[must_use]
    pub fn balance(&self) -> &'a Balance {
        self.balance
    }

    /// The `own@enemy` matchup override, when an enemy is known and the override exists.
    fn matchup(&self) -> Option<&'a EconomyOverride> {
        let enemy = self.enemy?;
        self.balance.matchup_overrides.get(&format!("{}@{enemy}", self.faction))
    }

    /// The faction default override, if any.
    fn faction_default(&self) -> Option<&'a EconomyOverride> {
        self.balance.faction_defaults.get(self.faction)
    }

    /// Override layers in precedence order: matchup, then faction default.
    fn layers(&self) -> impl Iterator<Item = &'a EconomyOverride> {
        self.matchup().into_iter().chain(self.faction_default())
    }

    /// Stock (count-mode) unit cost of one faction item.
    ///
    /// Precedence: matchup item, flat `own@enemy/item`, matchup category, faction item,
    /// flat `faction/item`, faction category, a running mod's item, flat `item`, then the global category default.
    #[must_use]
    pub fn item_units(&self, item: &str, category: ItemCategory) -> f64 {
        self.units_in(CostTable::Stock, item, category)
    }

    /// Unlock-mode unit cost of one faction item, layered like [`Prices::item_units`] over the unlock tables.
    #[must_use]
    pub fn unlock_units(&self, item: &str, category: ItemCategory) -> f64 {
        self.units_in(CostTable::Unlock, item, category)
    }

    /// Unit cost of one purchase: the unlock cost when the category is in unlock mode, else the stock cost,
    /// times the price multiplier.
    #[must_use]
    pub fn purchase_units(&self, item: &str, category: ItemCategory) -> f64 {
        let table = if self.balance.is_unlock(category.id()) { CostTable::Unlock } else { CostTable::Stock };
        self.units_in(table, item, category) * self.balance.price_multiplier
    }

    /// Rounded credits for one purchase of a faction item.
    #[must_use]
    pub fn purchase_credits(&self, item: &str, category: ItemCategory) -> u64 {
        self.balance.credits(self.purchase_units(item, category))
    }

    /// Unrounded credits for one purchase of a faction item; shop discounts cut this before rounding.
    #[must_use]
    pub fn purchase_exact(&self, item: &str, category: ItemCategory) -> f64 {
        self.purchase_units(item, category) * self.balance.scale
    }

    /// Layered unit cost of one item from the stock or the unlock tables.
    fn units_in(&self, table: CostTable, item: &str, category: ItemCategory) -> f64 {
        let flat = table.flat(self.balance);
        let item_of = |layer: &EconomyOverride| table.layer_items(layer).and_then(|map| map.get(item).copied());
        let category_of = |layer: &EconomyOverride| table.layer_categories(layer).and_then(|c| c.of(category));
        let matchup = self.enemy.and_then(|enemy| {
            let layer = self.matchup();
            layer
                .and_then(item_of)
                .or_else(|| flat.get(&format!("{}@{enemy}/{item}", self.faction)).copied())
                .or_else(|| layer.and_then(category_of))
        });
        let faction = self.faction_default();
        matchup
            .or_else(|| faction.and_then(item_of))
            .or_else(|| flat.get(&format!("{}/{item}", self.faction)).copied())
            .or_else(|| faction.and_then(category_of))
            .or_else(|| {
                let mod_costs = &self.balance.mod_costs;
                self.mods.iter().find_map(|id| mod_costs.get(id).and_then(|costs| table.mod_items(costs).get(item).copied()))
            })
            .or_else(|| flat.get(item).copied())
            .unwrap_or_else(|| table.global_categories(self.balance).of(category))
    }

    /// Ship cost in units.
    #[must_use]
    pub fn ship_units(&self) -> f64 {
        self.layers().find_map(|layer| layer.ship_cost).unwrap_or(self.balance.ship_cost)
    }

    /// Rounded ship-build credits, times the price multiplier.
    #[must_use]
    pub fn ship_credits(&self) -> u64 {
        self.balance.credits(self.ship_units() * self.balance.price_multiplier)
    }

    /// Ground win reward in units.
    #[must_use]
    pub fn win_reward_units(&self) -> f64 {
        self.layers().find_map(|layer| layer.win_reward).unwrap_or(self.balance.win_reward)
    }

    /// Credits for taking a neutral world: `conquerPercent` of the win reward, with no planet multiplier or bonus.
    #[must_use]
    pub fn conquer_credits(&self) -> u64 {
        self.balance.credits(self.win_reward_units() * self.balance.conquer_percent / 100.0)
    }

    /// Ground loss reward in units.
    #[must_use]
    pub fn loss_reward_units(&self) -> f64 {
        self.layers().find_map(|layer| layer.loss_reward).unwrap_or(self.balance.loss_reward)
    }

    /// Defender bonus in units.
    #[must_use]
    pub fn defend_reward_units(&self) -> f64 {
        self.layers().find_map(|layer| layer.defend_reward).unwrap_or(self.balance.defend_reward)
    }

    /// Starting treasury in units.
    #[must_use]
    pub fn starting_units(&self) -> f64 {
        self.layers().find_map(|layer| layer.starting_units).unwrap_or(self.balance.starting_units)
    }

    /// Rounded starting treasury.
    #[must_use]
    pub fn starting_credits(&self) -> u64 {
        self.balance.credits(self.starting_units())
    }

    /// The unit-price ladder of an upgrade, or `None` for an unknown upgrade id.
    #[must_use]
    pub fn ladder(&self, upgrade: &str) -> Option<&'a [f64]> {
        self.layers()
            .find_map(|layer| layer.tiers.as_ref().and_then(|tiers| tiers.ladder(upgrade)))
            .or_else(|| self.balance.tiers.ladder(upgrade))
    }

    /// Rounded credits for one rung of an upgrade, times the price multiplier, or `None` when the rung does not exist.
    #[must_use]
    pub fn rung_credits(&self, upgrade: &str, rung: usize) -> Option<u64> {
        self.ladder(upgrade)?.get(rung).map(|units| self.balance.credits(*units * self.balance.price_multiplier))
    }

    /// Unrounded credits for one rung; shop discounts cut this before rounding.
    #[must_use]
    pub fn rung_exact(&self, upgrade: &str, rung: usize) -> Option<f64> {
        self.ladder(upgrade)?.get(rung).map(|units| units * self.balance.price_multiplier * self.balance.scale)
    }
}

/// A planet's multipliers and owned bonus percents for one ground battle payout.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PayoutInput {
    /// Winner payout multiplier of the planet.
    pub win_multiplier: f64,
    /// Loser payout multiplier of the planet.
    pub loss_multiplier: f64,
    /// Bonus percent the winner earns from owned payout bonuses.
    pub winner_bonus_percent: f64,
    /// Bonus percent the loser earns from owned payout bonuses.
    pub loser_bonus_percent: f64,
}

/// Win and loss bases and the bonus-adjusted totals, each rounded once from exact amounts.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Payout {
    /// Winner base credits.
    pub win: u64,
    /// Loser base credits.
    pub loss: u64,
    /// Winner credits after bonuses.
    pub winner: u64,
    /// Loser credits after bonuses.
    pub loser: u64,
}

impl Payout {
    /// Computes a ground battle payout; `winner` and `loser` price each side's reward layers.
    #[must_use]
    pub fn compute(winner: &Prices<'_>, loser: &Prices<'_>, input: PayoutInput) -> Payout {
        let balance = winner.balance;
        let win_exact = winner.win_reward_units() * input.win_multiplier;
        let loss_exact = loser.loss_reward_units() * input.loss_multiplier;
        let win_bonus = 1.0 + input.winner_bonus_percent.max(0.0) / 100.0;
        let loss_bonus = 1.0 + input.loser_bonus_percent.max(0.0) / 100.0;
        Payout {
            win: balance.credits(win_exact),
            loss: balance.credits(loss_exact),
            winner: balance.credits(win_exact * win_bonus),
            loser: balance.credits(loss_exact * loss_bonus),
        }
    }

    /// Credits a defender earns for holding its planet: the flat defend reward, with no planet multiplier or battle income.
    #[must_use]
    pub fn defense(defender: &Prices<'_>) -> u64 {
        defender.balance.credits(defender.defend_reward_units())
    }
}
