//! The viewer's shop: live prices, locks, grants, owned stock, round buys, and teammates' votes.

use std::collections::BTreeMap;

use gc_content::{Side, Slug};
use serde::Serialize;

use crate::campaign::Campaign;
use crate::economy::{Economy, Market, Progress};
use crate::ids::{Credits, PlayerId};
use crate::snapshot::{CatalogItem, Unit, Upgrade};

/// One upgrade rung with its live price.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RungView {
    /// Label.
    pub label: String,
    /// Live price after discounts.
    pub price: Credits,
    /// Display color.
    pub color: Option<String>,
    /// Native rank granted (star unlocks).
    pub unlock_rank: Option<u32>,
}

/// One shop row.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase", rename_all_fields = "camelCase")]
pub enum ShopItemView {
    /// A faction unit.
    Unit {
        /// Item id.
        id: Slug,
        /// Name.
        name: String,
        /// Category id.
        category: String,
        /// Live price after discounts.
        cost: Credits,
        /// Spawns owned: team stock plus grants (0 for unlock-mode rows).
        owned: u32,
        /// Copies bought this turn.
        bought_this_round: u32,
        /// Credits spent this turn.
        spent_this_round: Credits,
        /// Teammates voting for it.
        votes: u32,
        /// True when the viewer voted for it.
        my_vote: bool,
        /// Planet that must be owned before buying.
        lock_planet: Option<String>,
        /// True for one-time side unlocks.
        unlock_mode: bool,
        /// Spawns per purchase (count mode).
        pack_size: u32,
        /// The side's bot quota plus grants, for count-mode reinforcements on a side with humans.
        #[serde(skip_serializing_if = "Option::is_none")]
        bot_owned: Option<u32>,
        /// Bot spawns per purchase, alongside `bot_owned`.
        #[serde(skip_serializing_if = "Option::is_none")]
        bot_pack_size: Option<u32>,
        /// Bot quota bought this turn, alongside `bot_owned`.
        #[serde(skip_serializing_if = "Option::is_none")]
        bot_bought_this_round: Option<u32>,
        /// True when already unlimited (unlocked or granted).
        unlimited: bool,
        /// Spawns per battle the comeback bonus adds while it lasts (never spent); 0 without it.
        comeback: u32,
        /// True when nothing more can be bought.
        finished: bool,
    },
    /// A shared upgrade.
    Upgrade {
        /// Item id.
        id: Slug,
        /// Name.
        name: String,
        /// Category id.
        category: String,
        /// Rungs with live prices.
        tiers: Vec<RungView>,
        /// Rung reached: bought plus grants, capped.
        owned_index: u32,
        /// Rungs bought this turn.
        bought_this_round: u32,
        /// Credits spent this turn.
        spent_this_round: Credits,
        /// Teammates voting for it.
        votes: u32,
        /// True when the viewer voted for it.
        my_vote: bool,
        /// Planet that must be owned before buying.
        lock_planet: Option<String>,
        /// Optional rung label prefix.
        label_prefix: Option<String>,
        /// The rung the comeback bonus lifts this upgrade to in battle while it lasts.
        comeback_index: Option<u32>,
        /// True when nothing more can be bought.
        finished: bool,
    },
}

/// The viewer's side shop.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShopView {
    /// The side.
    pub side: Side,
    /// The side's faction id.
    pub faction_id: Slug,
    /// Category tabs: id and label, in shop-rules order.
    pub categories: Vec<(String, String)>,
    /// Every row.
    pub items: Vec<ShopItemView>,
    /// The viewer's own shop vote.
    pub my_vote: Option<Slug>,
    /// True while the side holds the comeback bonus.
    pub comeback: bool,
}

impl Campaign {
    /// The shop of `side` as one of its seats sees it.
    pub(super) fn shop_view(&self, side: Side, me: Option<PlayerId>) -> ShopView {
        let rows = Rows::new(self, side, me);
        let items = rows.market.catalog.items.iter().map(|item| rows.row(item)).collect();
        let my_vote = rows.my_vote.clone();
        ShopView {
            side,
            faction_id: self.snapshot().factions[side].id.clone(),
            categories: self.categories(side),
            items,
            my_vote,
            comeback: self.streak(side).active(),
        }
    }

    /// Teammates' shop votes per item; the commander's own pick does not count.
    fn shop_tallies(&self, side: Side) -> BTreeMap<&Slug, u32> {
        let commander = self.office(side).commander();
        let mut tallies: BTreeMap<&Slug, u32> = BTreeMap::new();
        for (voter, item) in self.economy(side).votes() {
            let counts = Some(*voter) != commander && self.roster().get(*voter).is_some_and(|player| player.active_on(side));
            if counts {
                *tallies.entry(item).or_default() += 1;
            }
        }
        tallies
    }

    /// The categories used by a side's catalog, labelled and ordered as the content's shop rules list them.
    fn categories(&self, side: Side) -> Vec<(String, String)> {
        const ORDER: [&str; 4] = ["reinforcements", "vehicles", "heroes", "upgrades"];
        let used: Vec<&str> = self.snapshot().catalogs[side].items.iter().map(CatalogItem::category).collect();
        let mut tabs: Vec<(String, String)> = Vec::new();
        for category in &used {
            if !tabs.iter().any(|(id, _)| id == category) {
                tabs.push(((*category).to_owned(), title_case(category)));
            }
        }
        tabs.sort_by_key(|(id, _)| ORDER.iter().position(|known| known == id).unwrap_or(ORDER.len()));
        tabs
    }
}

/// What every shop row of one side reads: pricing, the treasury, vote tallies, and the viewer's vote.
struct Rows<'a> {
    campaign: &'a Campaign,
    side: Side,
    market: Market<'a>,
    economy: &'a Economy,
    tallies: BTreeMap<&'a Slug, u32>,
    my_vote: Option<Slug>,
}

/// The facts unit and upgrade rows share.
struct Common {
    progress: Progress,
    votes: u32,
    mine: bool,
    lock_planet: Option<String>,
    finished: bool,
}

impl<'a> Rows<'a> {
    /// Gathers the side's pricing and votes for viewer `me`.
    fn new(campaign: &'a Campaign, side: Side, me: Option<PlayerId>) -> Self {
        let economy = campaign.economy(side);
        let commander = campaign.office(side).commander();
        let my_vote = me.filter(|me| Some(*me) != commander).and_then(|me| economy.votes().get(&me).cloned());
        Self { campaign, side, market: campaign.market(side), economy, tallies: campaign.shop_tallies(side), my_vote }
    }

    /// One row of the shop.
    fn row(&self, item: &CatalogItem) -> ShopItemView {
        let common = self.common(item);
        match item {
            CatalogItem::Unit(unit) => self.unit_row(unit, common),
            CatalogItem::Upgrade(upgrade) => self.upgrade_row(upgrade, common),
        }
    }

    /// Progress, votes, lock, and finish state of a row.
    fn common(&self, item: &CatalogItem) -> Common {
        Common {
            progress: self.economy.progress(item.id().as_str()),
            votes: self.tallies.get(item.id()).copied().unwrap_or(0),
            mine: self.my_vote.as_ref() == Some(item.id()),
            lock_planet: self.market.lock_planet(item.id().as_str()).map(str::to_owned),
            finished: self.market.finished(item, self.economy),
        }
    }

    /// A unit row: owned stock (count mode), pack size, and unlimited flag.
    fn unit_row(&self, unit: &Unit, common: Common) -> ShopItemView {
        let market = &self.market;
        let unlock_mode = market.balance.is_unlock(unit.category.id());
        let stock = self.economy.pool().get(&unit.id).copied().unwrap_or(0);
        let granted = market.granted(unit.id.as_str());
        let bot_pack_size = market.bot_pack_for(unit);
        let bot_owned = bot_pack_size.map(|_| self.economy.bot_pool().get(&unit.id).copied().unwrap_or(0) + market.bot_granted(unit));
        ShopItemView::Unit {
            id: unit.id.clone(),
            name: unit.name.clone(),
            category: unit.category.id().to_owned(),
            cost: market.price(unit.id.as_str(), unit.cost, unit.exact_cost),
            owned: if unlock_mode { 0 } else { stock + granted },
            bought_this_round: common.progress.bought_this_round,
            spent_this_round: common.progress.spent_this_round,
            votes: common.votes,
            my_vote: common.mine,
            lock_planet: common.lock_planet,
            unlock_mode,
            pack_size: market.pack_for(unit),
            bot_owned,
            bot_pack_size,
            bot_bought_this_round: bot_pack_size.map(|_| common.progress.bot_bought_this_round),
            unlimited: market.unlimited(unit, self.economy),
            comeback: self.campaign.comeback_spawns(self.side, unit),
            finished: common.finished,
        }
    }

    /// An upgrade row: live rung prices and the rung reached.
    fn upgrade_row(&self, upgrade: &Upgrade, common: Common) -> ShopItemView {
        let tiers = upgrade
            .tiers
            .iter()
            .map(|rung| RungView {
                label: rung.rung.label.clone(),
                price: self.market.price(upgrade.id.as_str(), rung.price, rung.exact_price),
                color: rung.rung.color.clone(),
                unlock_rank: rung.rung.unlock_rank,
            })
            .collect();
        ShopItemView::Upgrade {
            id: upgrade.id.clone(),
            name: upgrade.name.clone(),
            category: upgrade.category.clone(),
            tiers,
            owned_index: self.market.effective_rung(upgrade, self.economy),
            bought_this_round: common.progress.bought_this_round,
            spent_this_round: common.progress.spent_this_round,
            votes: common.votes,
            my_vote: common.mine,
            lock_planet: common.lock_planet,
            label_prefix: upgrade.label_prefix.clone(),
            comeback_index: self.campaign.comeback_rung(self.side, upgrade),
            finished: common.finished,
        }
    }
}

/// `kebab-case` to `Title Case`.
fn title_case(id: &str) -> String {
    id.split('-')
        .map(|word| {
            let mut chars = word.chars();
            chars.next().map(|first| first.to_uppercase().chain(chars).collect::<String>()).unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}
