//! Campaign balance: unit costs, credit rounding, rewards, spawn modes, loadouts, timers, and elections.

mod patch;
mod pricing;

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

use crate::faction::{ItemCategory, RequiredMod};
use crate::issue::Issue;
use crate::{PerSide, Side};

pub use patch::PatchError;
pub use pricing::{Payout, PayoutInput, Prices};

/// The shipped balance every campaign starts from.
const SHIPPED: &str = include_str!("../../data/default.gameplay.json");

/// How credit amounts are rounded after converting units with `scale`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Rounding {
    /// Rounding step.
    pub step: Step,
    /// Rounding direction.
    pub mode: RoundingMode,
}

impl Default for Rounding {
    /// One order of magnitude below the amount, rounded up.
    fn default() -> Self {
        Self { step: Step::Magnitude, mode: RoundingMode::Up }
    }
}

/// A fixed rounding step, or one order of magnitude below each amount.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(try_from = "StepRepr", into = "StepRepr")]
pub enum Step {
    /// A fixed step of at least 1 credit.
    Fixed(u64),
    /// Hundreds round to tens, thousands to hundreds; under 100 rounds to whole credits.
    Magnitude,
}

/// File form of [`Step`]: a number, or the string `"magnitude"`.
#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum StepRepr {
    /// A fixed step.
    Fixed(u64),
    /// A named step.
    Named(String),
}

impl TryFrom<StepRepr> for Step {
    type Error = String;

    /// Accepts a number or `"magnitude"`.
    fn try_from(repr: StepRepr) -> Result<Self, String> {
        match repr {
            StepRepr::Fixed(step) => Ok(Step::Fixed(step)),
            StepRepr::Named(name) if name == "magnitude" => Ok(Step::Magnitude),
            StepRepr::Named(name) => Err(format!("Unknown rounding step \"{name}\"")),
        }
    }
}

impl From<Step> for StepRepr {
    /// Writes a number or `"magnitude"`.
    fn from(step: Step) -> Self {
        match step {
            Step::Fixed(step) => StepRepr::Fixed(step),
            Step::Magnitude => StepRepr::Named("magnitude".to_owned()),
        }
    }
}

/// Rounding direction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RoundingMode {
    /// Round up to the next step.
    Up,
    /// Round to the nearest step.
    Nearest,
    /// Round down to the previous step.
    Down,
}

/// Fallback unit costs per faction item category.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct CategoryCosts {
    /// Reinforcement cost in units.
    pub reinforcement: f64,
    /// Vehicle cost in units.
    pub vehicle: f64,
    /// Hero cost in units.
    pub hero: f64,
}

impl Default for CategoryCosts {
    /// Schema defaults.
    fn default() -> Self {
        Self { reinforcement: 0.1, vehicle: 0.4, hero: 1.0 }
    }
}

impl CategoryCosts {
    /// Schema defaults for unlock-mode purchases: five times the stock defaults.
    #[must_use]
    pub fn unlock_default() -> Self {
        Self { reinforcement: 0.5, vehicle: 2.0, hero: 5.0 }
    }

    /// The cost for one category.
    #[must_use]
    pub fn of(&self, category: ItemCategory) -> f64 {
        match category {
            ItemCategory::Reinforcements => self.reinforcement,
            ItemCategory::Vehicles => self.vehicle,
            ItemCategory::Heroes => self.hero,
        }
    }
}

/// Partial category costs inside a faction or matchup override.
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, Deserialize)]
pub struct CategoryCostOverride {
    /// Reinforcement cost in units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reinforcement: Option<f64>,
    /// Vehicle cost in units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vehicle: Option<f64>,
    /// Hero cost in units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hero: Option<f64>,
}

impl CategoryCostOverride {
    /// The overridden cost for one category, if any.
    #[must_use]
    pub fn of(&self, category: ItemCategory) -> Option<f64> {
        match category {
            ItemCategory::Reinforcements => self.reinforcement,
            ItemCategory::Vehicles => self.vehicle,
            ItemCategory::Heroes => self.hero,
        }
    }

    /// Every overridden value, in category order.
    fn values(&self) -> [Option<f64>; 3] {
        [self.reinforcement, self.vehicle, self.hero]
    }
}

/// Unit price ladders for the four shared upgrades; rung 0 is the starting rung.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct TierPrices {
    /// Gun tier rungs.
    #[serde(rename = "gun-tier")]
    pub gun_tier: Vec<f64>,
    /// Attachment rungs.
    #[serde(rename = "gun-attachments")]
    pub gun_attachments: Vec<f64>,
    /// Star card level rungs.
    #[serde(rename = "star-level")]
    pub star_level: Vec<f64>,
    /// Star card unlock rungs.
    #[serde(rename = "star-unlocks")]
    pub star_unlocks: Vec<f64>,
}

impl Default for TierPrices {
    /// Schema defaults.
    fn default() -> Self {
        Self {
            gun_tier: vec![0.0, 0.3, 0.6, 1.0, 1.5],
            gun_attachments: vec![0.0, 0.25, 0.5, 0.8],
            star_level: vec![0.0, 0.2, 0.5, 0.9],
            star_unlocks: vec![0.0, 0.4, 0.8, 1.3, 2.0],
        }
    }
}

impl TierPrices {
    /// The ladder for an upgrade id, if it is one of the four shared upgrades.
    #[must_use]
    pub fn ladder(&self, upgrade: &str) -> Option<&[f64]> {
        match upgrade {
            "gun-tier" => Some(&self.gun_tier),
            "gun-attachments" => Some(&self.gun_attachments),
            "star-level" => Some(&self.star_level),
            "star-unlocks" => Some(&self.star_unlocks),
            _ => None,
        }
    }

    /// Every `(upgrade id, ladder)` pair.
    #[must_use]
    pub fn ladders(&self) -> [(&'static str, &[f64]); 4] {
        [
            ("gun-tier", &self.gun_tier),
            ("gun-attachments", &self.gun_attachments),
            ("star-level", &self.star_level),
            ("star-unlocks", &self.star_unlocks),
        ]
    }
}

/// Partial ladders inside a faction or matchup override.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct TierPriceOverride {
    /// Gun tier rungs.
    #[serde(rename = "gun-tier", default, skip_serializing_if = "Option::is_none")]
    pub gun_tier: Option<Vec<f64>>,
    /// Attachment rungs.
    #[serde(rename = "gun-attachments", default, skip_serializing_if = "Option::is_none")]
    pub gun_attachments: Option<Vec<f64>>,
    /// Star card level rungs.
    #[serde(rename = "star-level", default, skip_serializing_if = "Option::is_none")]
    pub star_level: Option<Vec<f64>>,
    /// Star card unlock rungs.
    #[serde(rename = "star-unlocks", default, skip_serializing_if = "Option::is_none")]
    pub star_unlocks: Option<Vec<f64>>,
}

impl TierPriceOverride {
    /// The overridden ladder for an upgrade id, if any.
    #[must_use]
    pub fn ladder(&self, upgrade: &str) -> Option<&[f64]> {
        match upgrade {
            "gun-tier" => self.gun_tier.as_deref(),
            "gun-attachments" => self.gun_attachments.as_deref(),
            "star-level" => self.star_level.as_deref(),
            "star-unlocks" => self.star_unlocks.as_deref(),
            _ => None,
        }
    }
}

/// Economy values one faction default (`<faction>`) or matchup (`<own>@<enemy>`) overrides.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EconomyOverride {
    /// Starting treasury in units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub starting_units: Option<f64>,
    /// Win reward in units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub win_reward: Option<f64>,
    /// Loss reward in units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loss_reward: Option<f64>,
    /// Defence share of the capture payout.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub defend_reward: Option<f64>,
    /// Ship cost in units.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ship_cost: Option<f64>,
    /// Category cost fallbacks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category_defaults: Option<CategoryCostOverride>,
    /// Per-item unit costs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub item_costs: Option<BTreeMap<String, f64>>,
    /// Category fallbacks for unlock-mode purchases.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unlock_category_defaults: Option<CategoryCostOverride>,
    /// Per-item unit costs for unlock-mode purchases.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unlock_costs: Option<BTreeMap<String, f64>>,
    /// Upgrade ladders.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tiers: Option<TierPriceOverride>,
}

impl EconomyOverride {
    /// Drops the shop, upgrade, and ship prices, keeping the treasury and reward values.
    fn clear_prices(&mut self) {
        self.ship_cost = None;
        self.category_defaults = None;
        self.item_costs = None;
        self.unlock_category_defaults = None;
        self.unlock_costs = None;
        self.tiers = None;
    }
}

/// Default item prices a mod brings: they replace the flat item tables in campaigns that run the mod.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ModCosts {
    /// Per-item stock costs in units, keyed by item id.
    pub item_costs: BTreeMap<String, f64>,
    /// Per-item unlock-mode costs in units, keyed by item id.
    pub unlock_costs: BTreeMap<String, f64>,
}

/// Whether bought units are counted copies or a one-time side-wide unlock.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SpawnMode {
    /// Each purchase adds a pack of spawns.
    #[default]
    Count,
    /// One purchase unlocks unlimited spawns for the side.
    Unlock,
}

/// Spawn mode per faction item category.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct CategoryModes {
    /// Reinforcements.
    pub reinforcement: SpawnMode,
    /// Vehicles.
    pub vehicle: SpawnMode,
    /// Heroes.
    pub hero: SpawnMode,
}

/// Largest pack one purchase can add.
pub const MAX_PACK: u32 = 64;

/// Pack size as a line: `base + per_player * players_per_side`, rounded and kept within 1 to [`MAX_PACK`].
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PackFormula {
    /// Spawns before any players are counted (0 to 64).
    pub base: f64,
    /// Spawns added per player on a side (0 to 16).
    pub per_player: f64,
}

impl Default for PackFormula {
    /// A flat pack of one.
    fn default() -> Self {
        Self { base: 1.0, per_player: 0.0 }
    }
}

impl PackFormula {
    /// The pack for `players_per_side`, rounded to the nearest spawn.
    #[must_use]
    #[expect(clippy::cast_possible_truncation, clippy::cast_sign_loss, reason = "clamped to 1..=MAX_PACK first")]
    pub fn size(&self, players_per_side: u32) -> u32 {
        let raw = self.base + self.per_player * f64::from(players_per_side);
        if !raw.is_finite() {
            return 1;
        }
        raw.round().clamp(1.0, f64::from(MAX_PACK)) as u32
    }
}

/// Flat packs for bots: what one purchase adds to a human side's bot quota, and to an AI side's stock.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct BotPacks {
    /// Reinforcement spawns per purchase (1 to 64).
    pub reinforcements: u32,
    /// Vehicle spawns per purchase (1 to 64).
    pub vehicles: u32,
}

impl Default for BotPacks {
    /// Schema defaults.
    fn default() -> Self {
        Self { reinforcements: 10, vehicles: 4 }
    }
}

/// Lobby-size pack scaling for count-mode reinforcements and vehicles.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct PackScaling {
    /// Reinforcement pack formula.
    pub reinforcements: PackFormula,
    /// Vehicle pack formula.
    pub vehicles: PackFormula,
    /// Flat bot packs.
    pub bots: BotPacks,
}

impl Default for PackScaling {
    /// Schema defaults.
    fn default() -> Self {
        Self {
            reinforcements: PackFormula { base: 8.0, per_player: 0.4 },
            vehicles: PackFormula { base: 2.0, per_player: 0.15 },
            bots: BotPacks::default(),
        }
    }
}

/// A side's starting stock and upgrade rungs.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Loadout {
    /// Starting count-mode stock per item id.
    pub counts: BTreeMap<String, u32>,
    /// Starting unlock-mode item ids.
    pub unlocked: Vec<String>,
    /// Starting gun tier rung.
    pub gun_tier: u32,
    /// Starting attachment rung.
    pub attachment_tier: u32,
    /// Starting star card level rung.
    pub star_level: u32,
    /// Starting star unlock rung.
    pub star_unlocks: u32,
}

/// Commander election timing and thresholds.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ElectionRules {
    /// Minimum petition signatures (at least 1).
    pub petition_minimum: u32,
    /// Petition signatures as a percent of the side (0 to 100).
    pub petition_percent: u32,
    /// Ballot length in seconds (at least 1).
    pub ballot_seconds: u32,
    /// Percent of the side that must vote (0 to 100).
    pub quorum_percent: u32,
    /// Turns a new commander is immune from petitions.
    pub immunity_turns: u32,
    /// Turns between petitions on one side.
    pub call_cooldown_turns: u32,
    /// Seconds a disconnected commander keeps the seat (0 to 60).
    pub commander_disconnect_grace_seconds: u32,
}

impl Default for ElectionRules {
    /// Schema defaults.
    fn default() -> Self {
        Self {
            petition_minimum: 3,
            petition_percent: 25,
            ballot_seconds: 30,
            quorum_percent: 40,
            immunity_turns: 2,
            call_cooldown_turns: 1,
            commander_disconnect_grace_seconds: 5,
        }
    }
}

/// The whole shareable balance of a campaign.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Balance {
    /// Credits per unit.
    pub scale: f64,
    /// Credit rounding.
    pub rounding: Rounding,
    /// Capture reward in units, paid to the attacker that takes an enemy world; holding one pays a share of it.
    pub win_reward: f64,
    /// Ground loss reward in units, paid to an attacker whose ground attack fails.
    pub loss_reward: f64,
    /// Share of the capture payout (planet multiplier and battle income included) a side earns for holding its own
    /// world against an attack; 0 pays nothing.
    pub defend_reward: f64,
    /// Percent of the win reward paid for taking a neutral world (0 to 100); no multiplier or bonus applies.
    pub conquer_percent: f64,
    /// Starting treasury in units.
    pub starting_units: f64,
    /// Category fallback costs in units.
    pub category_defaults: CategoryCosts,
    /// Item costs in units, keyed `item`, `faction/item`, or `own@enemy/item`.
    pub item_costs: BTreeMap<String, f64>,
    /// Category fallback costs in units for unlock-mode purchases.
    pub unlock_category_defaults: CategoryCosts,
    /// Unlock-mode item costs in units, keyed like `item_costs`.
    pub unlock_costs: BTreeMap<String, f64>,
    /// Default item prices per mod, used over the flat item tables when the campaign runs that mod; files without
    /// the key get the shipped tables.
    #[serde(default = "shipped_mod_costs")]
    pub mod_costs: BTreeMap<RequiredMod, ModCosts>,
    /// Ship cost in units.
    pub ship_cost: f64,
    /// Multiplies every shop, upgrade, and ship price at once (positive; 1 keeps the listed prices).
    pub price_multiplier: f64,
    /// Upgrade ladders in units.
    pub tiers: TierPrices,
    /// Per-faction overrides keyed by faction id.
    pub faction_defaults: BTreeMap<String, EconomyOverride>,
    /// Per-matchup overrides keyed `own@enemy`.
    pub matchup_overrides: BTreeMap<String, EconomyOverride>,
    /// Spawn mode per category.
    pub modes: CategoryModes,
    /// Pack sizes by lobby size.
    pub pack_scaling: PackScaling,
    /// Starting loadout per side.
    pub loadout: PerSide<Loadout>,
    /// Planning timer in seconds (0 to 3600; 0 disables it).
    pub turn_seconds: u32,
    /// Ships per side (1 to 16).
    pub max_ships: u32,
    /// Commander elections.
    pub elections: ElectionRules,
}

impl Default for Balance {
    /// Schema defaults for every field (not the shipped balance; see [`Balance::shipped`]).
    fn default() -> Self {
        Self {
            scale: 1000.0,
            rounding: Rounding::default(),
            win_reward: 1.0,
            loss_reward: 0.2,
            defend_reward: 0.0,
            conquer_percent: 50.0,
            starting_units: 1.0,
            category_defaults: CategoryCosts::default(),
            item_costs: BTreeMap::new(),
            unlock_category_defaults: CategoryCosts::unlock_default(),
            unlock_costs: BTreeMap::new(),
            mod_costs: BTreeMap::new(),
            ship_cost: 1.5,
            price_multiplier: 1.0,
            tiers: TierPrices::default(),
            faction_defaults: BTreeMap::new(),
            matchup_overrides: BTreeMap::new(),
            modes: CategoryModes::default(),
            pack_scaling: PackScaling::default(),
            loadout: PerSide::default(),
            turn_seconds: 180,
            max_ships: 3,
            elections: ElectionRules::default(),
        }
    }
}

impl Balance {
    /// The balance shipped as `default.gameplay.json`.
    ///
    /// # Panics
    /// Panics when the embedded file is invalid, which a unit test rules out.
    #[must_use]
    pub fn shipped() -> Self {
        let balance: Balance = serde_json::from_str(SHIPPED).expect("shipped default.gameplay.json parses");
        assert!(balance.check().is_empty(), "shipped default.gameplay.json is valid");
        balance
    }

    /// This balance with every shop, upgrade, and ship price cleared, so two balances compare on everything else.
    #[must_use]
    pub fn without_prices(&self) -> Balance {
        let mut rest = self.clone();
        rest.category_defaults = CategoryCosts::default();
        rest.item_costs.clear();
        rest.unlock_category_defaults = CategoryCosts::default();
        rest.unlock_costs.clear();
        rest.mod_costs.clear();
        rest.ship_cost = 0.0;
        rest.price_multiplier = 1.0;
        rest.tiers = TierPrices::default();
        for overrides in [&mut rest.faction_defaults, &mut rest.matchup_overrides] {
            overrides.values_mut().for_each(EconomyOverride::clear_prices);
            overrides.retain(|_, override_| *override_ != EconomyOverride::default());
        }
        rest
    }

    /// Range and shape issues, with dotted paths.
    #[must_use]
    pub fn check(&self) -> Vec<Issue> {
        let mut issues = Vec::new();
        let mut need = |ok: bool, path: &str, message: &str| {
            if !ok {
                issues.push(Issue::new(path, message));
            }
        };
        need(self.scale > 0.0, "scale", "Must be positive");
        need(self.price_multiplier > 0.0, "priceMultiplier", "Must be positive");
        need((0.0..=100.0).contains(&self.conquer_percent), "conquerPercent", "Must be between 0 and 100");
        need(!matches!(self.rounding.step, Step::Fixed(0)), "rounding.step", "Must be at least 1");
        for (path, value) in [
            ("winReward", self.win_reward),
            ("lossReward", self.loss_reward),
            ("defendReward", self.defend_reward),
            ("startingUnits", self.starting_units),
            ("shipCost", self.ship_cost),
            ("categoryDefaults.reinforcement", self.category_defaults.reinforcement),
            ("categoryDefaults.vehicle", self.category_defaults.vehicle),
            ("categoryDefaults.hero", self.category_defaults.hero),
            ("unlockCategoryDefaults.reinforcement", self.unlock_category_defaults.reinforcement),
            ("unlockCategoryDefaults.vehicle", self.unlock_category_defaults.vehicle),
            ("unlockCategoryDefaults.hero", self.unlock_category_defaults.hero),
        ] {
            need(value >= 0.0, path, "Must not be negative");
        }
        need(self.item_costs.values().all(|cost| *cost >= 0.0), "itemCosts", "Item costs must not be negative");
        need(self.unlock_costs.values().all(|cost| *cost >= 0.0), "unlockCosts", "Unlock costs must not be negative");
        need(
            self.mod_costs.values().all(|costs| costs.item_costs.values().chain(costs.unlock_costs.values()).all(|cost| *cost >= 0.0)),
            "modCosts",
            "Mod costs must not be negative",
        );
        need(self.tiers.ladders().iter().all(|(_, ladder)| ladder.iter().all(|v| *v >= 0.0)), "tiers", "Must not be negative");
        need(self.turn_seconds <= 3600, "turnSeconds", "Must be between 0 and 3600");
        need((1..=16).contains(&self.max_ships), "maxShips", "Must be between 1 and 16");
        for (path, formula) in [("packScaling.reinforcements", self.pack_scaling.reinforcements), ("packScaling.vehicles", self.pack_scaling.vehicles)] {
            need((0.0..=f64::from(MAX_PACK)).contains(&formula.base), path, "Base must be between 0 and 64");
            need((0.0..=16.0).contains(&formula.per_player), path, "Per player must be between 0 and 16");
        }
        for (path, pack) in [("packScaling.bots.reinforcements", self.pack_scaling.bots.reinforcements), ("packScaling.bots.vehicles", self.pack_scaling.bots.vehicles)] {
            need((1..=MAX_PACK).contains(&pack), path, "Must be between 1 and 64");
        }
        let rules = &self.elections;
        need(rules.petition_minimum >= 1, "elections.petitionMinimum", "Must be at least 1");
        need(rules.petition_percent <= 100, "elections.petitionPercent", "Must be between 0 and 100");
        need(rules.ballot_seconds >= 1, "elections.ballotSeconds", "Must be at least 1");
        need(rules.quorum_percent <= 100, "elections.quorumPercent", "Must be between 0 and 100");
        need(rules.commander_disconnect_grace_seconds <= 60, "elections.commanderDisconnectGraceSeconds", "Must be between 0 and 60");
        issues.extend(self.override_issues());
        issues
    }

    /// Issues in faction and matchup override keys and values.
    fn override_issues(&self) -> Vec<Issue> {
        let mut issues = Vec::new();
        for (key, override_) in &self.matchup_overrides {
            let parts: Vec<&str> = key.split('@').collect();
            if parts.len() != 2 || parts.iter().any(|part| part.is_empty() || part.contains('/')) {
                issues.push(Issue::new(
                    format!("matchupOverrides.{key}"),
                    "Matchup override keys must follow <ownFaction>@<enemyFaction>",
                ));
            }
            issues.extend(override_negative(override_, &format!("matchupOverrides.{key}")));
        }
        for (key, override_) in &self.faction_defaults {
            if key.is_empty() {
                issues.push(Issue::new("factionDefaults", "Faction default keys must not be empty"));
            }
            issues.extend(override_negative(override_, &format!("factionDefaults.{key}")));
        }
        issues
    }

    /// The starting loadout for one side.
    #[must_use]
    pub fn loadout_of(&self, side: Side) -> &Loadout {
        &self.loadout[side]
    }
}

/// The mod price tables of the shipped balance, for gameplay files written before mods had their own prices.
fn shipped_mod_costs() -> BTreeMap<RequiredMod, ModCosts> {
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    /// Just the `modCosts` key of the shipped file.
    struct Shipped {
        mod_costs: BTreeMap<RequiredMod, ModCosts>,
    }
    serde_json::from_str::<Shipped>(SHIPPED).expect("shipped default.gameplay.json has modCosts").mod_costs
}

/// Issues for negative numbers inside one economy override.
fn override_negative(override_: &EconomyOverride, path: &str) -> Vec<Issue> {
    let scalars =
        [override_.starting_units, override_.win_reward, override_.loss_reward, override_.defend_reward, override_.ship_cost];
    let categories = [override_.category_defaults, override_.unlock_category_defaults]
        .into_iter()
        .flat_map(|costs| costs.map_or([None; 3], |c| c.values()));
    let items = [&override_.item_costs, &override_.unlock_costs]
        .into_iter()
        .flatten()
        .flat_map(|costs| costs.values().copied().map(Some));
    let ladders = override_.tiers.iter().flat_map(|tiers| {
        [&tiers.gun_tier, &tiers.gun_attachments, &tiers.star_level, &tiers.star_unlocks]
            .into_iter()
            .flatten()
            .flatten()
            .copied()
            .map(Some)
    });
    let negative = scalars.into_iter().chain(categories).chain(items).chain(ladders).flatten().any(|value| value < 0.0);
    if negative { vec![Issue::new(path, "Override values must not be negative")] } else { Vec::new() }
}

#[cfg(test)]
mod tests;
