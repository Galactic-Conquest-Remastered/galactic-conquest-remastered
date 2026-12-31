//! A side's treasury and shop: credits, purchases, team stock, unlocks, and advisory shop votes.

use std::collections::BTreeMap;

use gc_content::{
    Balance, Bonus, Galaxy, Granted, ItemCategory, Loadout, Side, Slug, granted_of, has_unlock, percent_off, recruited_pack, ship_percent_off,
};
use serde::{Deserialize, Serialize};

use crate::board::Board;
use crate::ids::{Credits, PlayerId};
use crate::reject::Reject;
use crate::snapshot::{Catalog, CatalogItem, Unit, Upgrade};

/// Planning phases a side's ledger keeps: enough for a commander to see how its troops and money moved lately.
const LEDGER_TURNS: usize = 24;

/// One planning phase of one side: its reinforcement stock when planning opened, and its stock and money when it
/// closed, so a commander can tell when a battle drained its troops and what it has earned since.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnRecord {
    /// The turn number.
    pub turn: u32,
    /// Reinforcement spawns in stock when planning opened.
    pub troops_before: u32,
    /// The side's state when planning closed; `None` while it is open.
    pub closed: Option<TurnClose>,
}

/// A side's state when one planning phase closed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnClose {
    /// Reinforcement spawns in stock.
    pub troops: u32,
    /// Treasury plus lifetime shop spending: everything the side has had to spend in the shop so far.
    pub wealth: Credits,
    /// Lifetime shop spending on reinforcements.
    pub troops_spent: Credits,
}

/// A side's standing when one planning phase closed, kept for the whole campaign so the Campaign tab can graph it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrendPoint {
    /// The turn number.
    pub turn: u32,
    /// Treasury.
    pub credits: Credits,
    /// Reinforcement spawns in stock, grants included, as the shop shows them.
    pub troops: u32,
    /// The rung each upgrade effectively stands at.
    pub upgrades: BTreeMap<Slug, u32>,
}

/// Permanent and per-turn purchase counts for one shop row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    /// Copies bought (count mode), unlocks bought, or rungs paid for (upgrades).
    pub bought: u32,
    /// The highest upgrade rung the side paid for; it stays when a grant planet is lost.
    #[serde(default)]
    pub reached: u32,
    /// Credits spent on the row.
    pub spent: Credits,
    /// Copies or rungs bought this turn.
    pub bought_this_round: u32,
    /// Credits spent on the row this turn.
    pub spent_this_round: Credits,
    /// Bot quota added to the row this turn; older saves lack it.
    #[serde(default)]
    pub bot_bought_this_round: u32,
}

impl Progress {
    /// Records one purchase.
    fn record(&mut self, qty: u32, price: Credits) {
        self.bought = self.bought.saturating_add(qty);
        self.spent = self.spent.plus(price);
        self.bought_this_round = self.bought_this_round.saturating_add(qty);
        self.spent_this_round = self.spent_this_round.plus(price);
    }
}

/// One side's money and shop state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Economy {
    credits: Credits,
    shop: BTreeMap<Slug, Progress>,
    pool: BTreeMap<Slug, u32>,
    /// Reinforcement stock of the side's bots, apart from the humans' pool; older saves lack it.
    #[serde(default)]
    bot_pool: BTreeMap<Slug, u32>,
    unlocks: Vec<Slug>,
    votes: BTreeMap<PlayerId, Slug>,
    /// The side's recent planning phases, oldest first; older saves lack it.
    #[serde(default)]
    ledger: Vec<TurnRecord>,
    /// The side's standing at the close of every planning phase, oldest first; older saves lack it.
    #[serde(default)]
    trend: Vec<TrendPoint>,
}

/// A completed purchase, reported to the side as news.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Purchase {
    /// Item id.
    pub item: Slug,
    /// Item name.
    pub name: String,
    /// Rung label for upgrades.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tier_label: Option<String>,
    /// Spawns added, for count-mode units.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub qty: Option<u32>,
    /// Spawns added to the side's bot quota, for reinforcements on a side with humans.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bot_qty: Option<u32>,
    /// Credits paid.
    pub price: Credits,
    /// True when nothing more of this row can be bought this way (unlock bought or rung taken).
    pub exhausted: bool,
}

impl Economy {
    /// A fresh economy: starting credits, an empty row per item, and the side's starting loadout.
    #[must_use]
    pub fn new(catalog: &Catalog, loadout: &Loadout, balance: &Balance, credits: Credits) -> Self {
        let mut economy = Self {
            credits,
            shop: catalog.items.iter().map(|item| (item.id().clone(), Progress::default())).collect(),
            pool: BTreeMap::new(),
            bot_pool: BTreeMap::new(),
            unlocks: Vec::new(),
            votes: BTreeMap::new(),
            ledger: Vec::new(),
            trend: Vec::new(),
        };
        economy.seed(catalog, loadout, balance);
        economy
    }

    /// Applies the starting loadout: count-mode stock (reinforcements and vehicles also to the bot quota), unlock-mode
    /// unlocks, and upgrade rungs.
    fn seed(&mut self, catalog: &Catalog, loadout: &Loadout, balance: &Balance) {
        for (item, qty) in &loadout.counts {
            if let Some(CatalogItem::Unit(unit)) = catalog.find(item)
                && *qty >= 1 && !balance.is_unlock(unit.category.id()) {
                    self.pool.insert(unit.id.clone(), *qty);
                    if ItemCategory::has_bot_quota(unit.category.id()) {
                        self.bot_pool.insert(unit.id.clone(), *qty);
                    }
                }
        }
        for item in &loadout.unlocked {
            if let Some(CatalogItem::Unit(unit)) = catalog.find(item)
                && balance.is_unlock(unit.category.id()) && !self.unlocks.contains(&unit.id) {
                    self.unlocks.push(unit.id.clone());
                }
        }
        let rungs = [
            ("gun-tier", loadout.gun_tier),
            ("gun-attachments", loadout.attachment_tier),
            ("star-level", loadout.star_level),
            ("star-unlocks", loadout.star_unlocks),
        ];
        for (id, rung) in rungs {
            if let (Some(CatalogItem::Upgrade(upgrade)), Some(row)) = (catalog.find(id), self.shop.get_mut(id)) {
                row.bought = rung.min(upgrade.top_rung());
            }
        }
    }

    /// Credits in the treasury.
    #[must_use]
    pub fn credits(&self) -> Credits {
        self.credits
    }

    /// Adds battle earnings.
    pub fn earn(&mut self, amount: Credits) {
        self.credits = self.credits.plus(amount);
    }

    /// Pays `amount`, or fails without spending.
    ///
    /// # Errors
    /// Returns [`Reject::NotEnoughCredits`] when the treasury is short.
    pub fn pay(&mut self, amount: Credits) -> Result<(), Reject> {
        self.credits = self.credits.minus(amount).ok_or(Reject::NotEnoughCredits)?;
        Ok(())
    }

    /// Purchase progress for a row.
    #[must_use]
    pub fn progress(&self, item: &str) -> Progress {
        self.shop.get(item).copied().unwrap_or_default()
    }

    /// Every row's progress.
    #[must_use]
    pub fn shop(&self) -> &BTreeMap<Slug, Progress> {
        &self.shop
    }

    /// Team stock of count-mode units.
    #[must_use]
    pub fn pool(&self) -> &BTreeMap<Slug, u32> {
        &self.pool
    }

    /// Reinforcement and vehicle stock of the side's bots, apart from the humans' pool.
    #[must_use]
    pub fn bot_pool(&self) -> &BTreeMap<Slug, u32> {
        &self.bot_pool
    }

    /// Unlock-mode items the side has unlocked.
    #[must_use]
    pub fn unlocks(&self) -> &[Slug] {
        &self.unlocks
    }

    /// Adds free unlocks the side does not already have; they stay for good.
    pub fn claim_unlocks(&mut self, items: impl IntoIterator<Item = Slug>) {
        for item in items {
            if !self.unlocks.contains(&item) {
                self.unlocks.push(item);
            }
        }
    }

    /// Advisory shop votes by teammate.
    #[must_use]
    pub fn votes(&self) -> &BTreeMap<PlayerId, Slug> {
        &self.votes
    }

    /// Records one teammate's advisory vote, replacing any earlier one.
    pub fn vote(&mut self, voter: PlayerId, item: Slug) {
        self.votes.insert(voter, item);
    }

    /// Removes one teammate's vote.
    pub fn forget_voter(&mut self, voter: PlayerId) {
        self.votes.remove(&voter);
    }

    /// The side's recent planning phases, oldest first.
    #[must_use]
    pub fn ledger(&self) -> &[TurnRecord] {
        &self.ledger
    }

    /// The side's standing at the close of every planning phase so far, oldest first.
    #[must_use]
    pub fn trend(&self) -> &[TrendPoint] {
        &self.trend
    }

    /// Records the side's standing at the close of a planning phase, replacing an earlier point for the same turn.
    pub fn record_trend(&mut self, point: TrendPoint) {
        if self
            .trend
            .last()
            .is_some_and(|last| last.turn == point.turn)
        {
            self.trend.pop();
        }
        self.trend.push(point);
    }

    /// Treasury plus lifetime shop spending: everything the side has had to spend in the shop so far.
    #[must_use]
    pub fn wealth(&self) -> Credits {
        self.shop.values().fold(self.credits, |sum, row| sum.plus(row.spent))
    }

    /// Opens the ledger entry of planning phase `turn` with `troops` reinforcement spawns in stock, dropping the oldest
    /// entry past [`LEDGER_TURNS`].
    pub fn open_turn_record(&mut self, turn: u32, troops: u32) {
        self.ledger.push(TurnRecord { turn, troops_before: troops, closed: None });
        if self.ledger.len() > LEDGER_TURNS {
            self.ledger.remove(0);
        }
    }

    /// Closes the open ledger entry with `troops` reinforcement spawns in stock and `troops_spent` lifetime
    /// reinforcement spending; nothing happens when no entry is open.
    pub fn close_turn_record(&mut self, troops: u32, troops_spent: Credits) {
        let wealth = self.wealth();
        if let Some(record) = self.ledger.last_mut().filter(|record| record.closed.is_none()) {
            record.closed = Some(TurnClose { troops, wealth, troops_spent });
        }
    }

    /// Starts a new turn: per-round tallies and votes reset.
    pub fn reset_for_turn(&mut self) {
        for row in self.shop.values_mut() {
            row.bought_this_round = 0;
            row.spent_this_round = Credits::ZERO;
            row.bot_bought_this_round = 0;
        }
        self.votes.clear();
    }

    /// Spends stock that died in battle and returns how many spawns it took; the caller leaves out unlimited units.
    pub fn consume(&mut self, item: &str, count: u32) -> u32 {
        take(&mut self.pool, item, count)
    }

    /// Spends bot quota that died in battle and returns how many spawns it took.
    pub fn consume_bots(&mut self, item: &str, count: u32) -> u32 {
        take(&mut self.bot_pool, item, count)
    }

    /// Drops every vote for an item that can no longer be bought the voted way.
    fn clear_votes_for(&mut self, item: &Slug) {
        self.votes.retain(|_, voted| voted != item);
    }
}

/// Takes up to `count` of `item` out of a stock, dropping the row at zero; returns how many it took.
fn take(stock: &mut BTreeMap<Slug, u32>, item: &str, count: u32) -> u32 {
    let Some(have) = stock.get_mut(item) else { return 0 };
    let taken = count.min(*have);
    *have -= taken;
    if *have == 0 {
        stock.remove(item);
    }
    taken
}

/// Read-only pricing for one side: planet bonuses it owns, lobby-size packs, and the balance.
#[derive(Debug, Clone, Copy)]
pub struct Market<'a> {
    /// The side's priced catalog.
    pub catalog: &'a Catalog,
    /// The campaign galaxy.
    pub galaxy: &'a Galaxy,
    /// Current ownership.
    pub board: &'a Board,
    /// The buying side.
    pub side: Side,
    /// The buying side's faction id.
    pub faction: &'a str,
    /// Campaign balance.
    pub balance: &'a Balance,
    /// Effective players per side frozen for this turn's pack sizes.
    pub pack_players: u32,
    /// True on a side only bots play (the AI side in singleplayer and co-op): its purchases add the bot packs.
    pub bots_only: bool,
}

impl Market<'_> {
    /// Bonus rows on planets the side owns that apply to its faction.
    fn owned_bonuses(&self) -> Vec<Bonus> {
        self.galaxy
            .planets()
            .iter()
            .filter(|planet| self.board.owner(planet.id().as_str()) == Some(self.side))
            .flat_map(|planet| planet.bonuses().iter().filter(|bonus| bonus.applies_to(self.faction)).cloned())
            .collect()
    }

    /// Percent off an item from owned shop-discount planets, capped at 100.
    #[must_use]
    pub fn percent_off(&self, item: &str) -> u32 {
        percent_off(&self.owned_bonuses(), item, self.faction)
    }

    /// Live price after discounts.
    #[must_use]
    pub fn price(&self, item: &str, base: Credits, exact: f64) -> Credits {
        Credits::new(self.balance.discounted_price(base.get(), exact, self.percent_off(item)))
    }

    /// False when a planet gates the item and the side owns none of the gating planets.
    #[must_use]
    pub fn can_buy(&self, item: &str) -> bool {
        let gated = self.galaxy.planets().iter().any(|planet| has_unlock(planet.bonuses(), item, self.faction));
        !gated || has_unlock(&self.owned_bonuses(), item, self.faction)
    }

    /// The planet that would unlock the item, while it is locked.
    #[must_use]
    pub fn lock_planet(&self, item: &str) -> Option<&str> {
        if self.can_buy(item) {
            return None;
        }
        self.galaxy.planets().iter().find(|planet| has_unlock(planet.bonuses(), item, self.faction)).map(gc_content::Planet::name)
    }

    /// Percent off every ship from owned shipyards, capped at 100.
    #[must_use]
    pub fn ship_percent_off(&self) -> u32 {
        ship_percent_off(&self.owned_bonuses(), self.faction)
    }

    /// Live ship price: the listed `base` after owned shipyard discounts.
    #[must_use]
    #[expect(clippy::cast_precision_loss, reason = "ship prices are far below 2^53")]
    pub fn ship_price(&self, base: Credits) -> Credits {
        Credits::new(self.balance.discounted_price(base.get(), base.get() as f64, self.ship_percent_off()))
    }

    /// Spawns one purchase of a count-mode unit adds to the side's stock: the lobby-size pack (the bot pack on a
    /// side only bots play), made bigger by owned recruitment centers.
    #[must_use]
    pub fn pack_for(&self, unit: &Unit) -> u32 {
        let category = unit.category.id();
        if self.balance.is_unlock(category) {
            return self.balance.pack_size(category, self.pack_players).max(1);
        }
        let bot_pack = self.balance.bot_pack_size(category).filter(|_| self.bots_only);
        let pack = bot_pack.unwrap_or_else(|| self.balance.pack_size(category, self.pack_players).max(1));
        self.recruited(unit, pack)
    }

    /// Spawns one purchase adds to the bot quota: count-mode reinforcements and vehicles on a side with humans get the
    /// bot pack, made bigger by owned recruitment centers; every other row gets none.
    #[must_use]
    pub fn bot_pack_for(&self, unit: &Unit) -> Option<u32> {
        if self.bots_only {
            return None;
        }
        self.bot_pack(unit)
    }

    /// The bot pack of a category that has one, with owned recruitment centers.
    fn bot_pack(&self, unit: &Unit) -> Option<u32> {
        self.balance.bot_pack_size(unit.category.id()).map(|pack| self.recruited(unit, pack))
    }

    /// A pack of `base` spawns with owned recruitment centers.
    fn recruited(&self, unit: &Unit, base: u32) -> u32 {
        recruited_pack(&self.owned_bonuses(), unit.id.as_str(), self.faction, base)
    }

    /// Free spawns, copies or rungs of a row from owned planets captured this campaign, as the side's own stock counts
    /// them: a granted pack is as large as one purchase.
    #[must_use]
    pub fn granted(&self, item: &str) -> u32 {
        let pack = match self.catalog.find(item) {
            Some(CatalogItem::Unit(unit)) => self.pack_for(unit),
            _ => 1,
        };
        self.grants(item).total(pack)
    }

    /// Free spawns the bot quota gets from the same grants: a granted pack is as large as one bot pack.
    #[must_use]
    pub fn bot_granted(&self, unit: &Unit) -> u32 {
        let pack = self.bot_pack(unit).unwrap_or_else(|| self.pack_for(unit));
        self.grants(unit.id.as_str()).total(pack)
    }

    /// Grant rows of owned planets that were captured this campaign; a planet owned from the start grants nothing until
    /// it is lost and retaken. Units in an unlock-mode category get none: grants are count-mode and upgrade bonuses.
    fn grants(&self, item: &str) -> Granted {
        if self.is_unlock_unit(item) {
            return Granted::default();
        }
        let rows: Vec<Bonus> = self
            .galaxy
            .planets()
            .iter()
            .filter(|planet| self.board.owner(planet.id().as_str()) == Some(self.side) && self.board.was_conquered(planet.id().as_str()))
            .flat_map(|planet| planet.bonuses().iter().filter(|bonus| bonus.applies_to(self.faction)).cloned())
            .collect();
        granted_of(&rows, item, self.faction)
    }

    /// The rung an upgrade effectively stands at: paid rungs plus grants, never below the highest rung paid for,
    /// capped at the top.
    #[must_use]
    pub fn effective_rung(&self, upgrade: &Upgrade, economy: &Economy) -> u32 {
        let progress = economy.progress(upgrade.id.as_str());
        progress.bought.saturating_add(self.granted(upgrade.id.as_str())).max(progress.reached).min(upgrade.top_rung())
    }

    /// True when an unlock-mode unit is already unlimited (bought or freely unlocked).
    #[must_use]
    pub fn unlimited(&self, unit: &Unit, economy: &Economy) -> bool {
        self.balance.is_unlock(unit.category.id()) && economy.unlocks.contains(&unit.id)
    }

    /// Unlock-mode units the side gets for good by holding a planet with a free unlock row.
    #[must_use]
    pub fn free_unlocks(&self) -> Vec<Slug> {
        self.owned_bonuses()
            .into_iter()
            .filter_map(|bonus| match bonus {
                Bonus::Unlock { item, free: true, .. } if self.is_unlock_unit(item.as_str()) => Some(item),
                _ => None,
            })
            .collect()
    }

    /// True when `item` is a catalog unit in an unlock-mode category.
    fn is_unlock_unit(&self, item: &str) -> bool {
        matches!(self.catalog.find(item), Some(CatalogItem::Unit(unit)) if self.balance.is_unlock(unit.category.id()))
    }

    /// True when the item cannot be voted for or bought further right now.
    #[must_use]
    pub fn finished(&self, item: &CatalogItem, economy: &Economy) -> bool {
        if !self.can_buy(item.id().as_str()) {
            return true;
        }
        match item {
            CatalogItem::Unit(unit) => self.unlimited(unit, economy),
            CatalogItem::Upgrade(upgrade) => self.next_rung(upgrade, economy).is_none(),
        }
    }

    /// The next rung to buy, if any remains.
    fn next_rung<'u>(&self, upgrade: &'u Upgrade, economy: &Economy) -> Option<(usize, &'u crate::snapshot::PricedRung)> {
        let next = usize::try_from(self.effective_rung(upgrade, economy)).ok()? + 1;
        upgrade.tiers.get(next).map(|rung| (next, rung))
    }

    /// Buys one row outright from the treasury.
    ///
    /// # Errors
    /// Returns why the purchase is refused: unknown, locked, finished, or unaffordable.
    pub fn buy(&self, item: &str, economy: &mut Economy) -> Result<Purchase, Reject> {
        let entry = self.catalog.find(item).ok_or(Reject::UnknownItem)?;
        if !self.can_buy(item) {
            return Err(Reject::ItemLocked);
        }
        let purchase = match entry {
            CatalogItem::Unit(unit) if self.balance.is_unlock(unit.category.id()) => self.buy_unlock(unit, economy)?,
            CatalogItem::Unit(unit) => self.buy_pack(unit, economy)?,
            CatalogItem::Upgrade(upgrade) => self.buy_rung(upgrade, economy)?,
        };
        if purchase.exhausted {
            economy.clear_votes_for(&purchase.item);
        }
        Ok(purchase)
    }

    /// Buys a one-time unlock.
    fn buy_unlock(&self, unit: &Unit, economy: &mut Economy) -> Result<Purchase, Reject> {
        if self.unlimited(unit, economy) {
            return Err(Reject::ItemFinished);
        }
        let price = self.price(unit.id.as_str(), unit.cost, unit.exact_cost);
        economy.pay(price)?;
        economy.unlocks.push(unit.id.clone());
        economy.shop.entry(unit.id.clone()).or_default().record(1, price);
        Ok(Purchase { item: unit.id.clone(), name: unit.name.clone(), tier_label: None, qty: None, bot_qty: None, price, exhausted: true })
    }

    /// Buys a pack of count-mode spawns sized by lobby size and owned recruitment centers, and on a side with humans
    /// a bot pack of reinforcements for its bot quota.
    fn buy_pack(&self, unit: &Unit, economy: &mut Economy) -> Result<Purchase, Reject> {
        let price = self.price(unit.id.as_str(), unit.cost, unit.exact_cost);
        economy.pay(price)?;
        let pack = self.pack_for(unit);
        let pool = economy.pool.entry(unit.id.clone()).or_default();
        *pool = pool.saturating_add(pack);
        let bot_qty = self.bot_pack_for(unit);
        let row = economy.shop.entry(unit.id.clone()).or_default();
        row.record(pack, price);
        if let Some(bots) = bot_qty {
            row.bot_bought_this_round = row.bot_bought_this_round.saturating_add(bots);
            let quota = economy.bot_pool.entry(unit.id.clone()).or_default();
            *quota = quota.saturating_add(bots);
        }
        Ok(Purchase { item: unit.id.clone(), name: unit.name.clone(), tier_label: None, qty: Some(pack), bot_qty, price, exhausted: false })
    }

    /// Buys the next upgrade rung.
    fn buy_rung(&self, upgrade: &Upgrade, economy: &mut Economy) -> Result<Purchase, Reject> {
        let (next, rung) = self.next_rung(upgrade, economy).ok_or(Reject::ItemFinished)?;
        let price = self.price(upgrade.id.as_str(), rung.price, rung.exact_price);
        economy.pay(price)?;
        let progress = economy.shop.entry(upgrade.id.clone()).or_default();
        progress.record(1, price);
        progress.reached = u32::try_from(next).unwrap_or(u32::MAX);
        Ok(Purchase {
            item: upgrade.id.clone(),
            name: upgrade.name.clone(),
            tier_label: Some(rung.rung.label.clone()),
            qty: None,
            bot_qty: None,
            price,
            exhausted: true,
        })
    }
}
