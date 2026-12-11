//! The content a campaign froze at setup: its galaxy for the matchup, faction cards, and priced shop catalogs.

use gc_content::{Balance, Content, Faction, Galaxy, ItemCategory, PerSide, RequiredMod, Rung, ShopRules, Side, Slug};
use serde::{Deserialize, Serialize};

use crate::ids::Credits;
use crate::settings::{Settings, SettingsError};

/// A faction as a campaign shows it: id, name, and its ship price.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FactionCard {
    /// Faction id.
    pub id: Slug,
    /// Display name.
    pub name: String,
    /// Credits to build one ship.
    pub ship_cost: Credits,
}

/// A buyable faction unit with its listed and exact price.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Unit {
    /// Item id.
    pub id: Slug,
    /// Display name.
    pub name: String,
    /// Shop category.
    pub category: ItemCategory,
    /// Listed price.
    pub cost: Credits,
    /// Unrounded price; discounts cut this before rounding.
    pub exact_cost: f64,
}

/// One priced rung of an upgrade.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PricedRung {
    /// The rung as the shop rules define it.
    #[serde(flatten)]
    pub rung: Rung,
    /// Listed price.
    pub price: Credits,
    /// Unrounded price; discounts cut this before rounding.
    pub exact_price: f64,
}

/// A tiered upgrade bought rung by rung.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Upgrade {
    /// Upgrade id.
    pub id: Slug,
    /// Display name.
    pub name: String,
    /// Shop category id.
    pub category: String,
    /// Optional rung label prefix.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label_prefix: Option<String>,
    /// Rungs in order; rung 0 is the free starting rung.
    pub tiers: Vec<PricedRung>,
}

impl Upgrade {
    /// Index of the last rung.
    #[must_use]
    pub fn top_rung(&self) -> u32 {
        u32::try_from(self.tiers.len().saturating_sub(1)).unwrap_or(u32::MAX)
    }
}

/// One shop row.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum CatalogItem {
    /// A faction unit.
    Unit(Unit),
    /// A shared upgrade.
    Upgrade(Upgrade),
}

impl CatalogItem {
    /// Item id.
    #[must_use]
    pub fn id(&self) -> &Slug {
        match self {
            CatalogItem::Unit(unit) => &unit.id,
            CatalogItem::Upgrade(upgrade) => &upgrade.id,
        }
    }

    /// Display name.
    #[must_use]
    pub fn name(&self) -> &str {
        match self {
            CatalogItem::Unit(unit) => &unit.name,
            CatalogItem::Upgrade(upgrade) => &upgrade.name,
        }
    }

    /// Shop category id.
    #[must_use]
    pub fn category(&self) -> &str {
        match self {
            CatalogItem::Unit(unit) => unit.category.id(),
            CatalogItem::Upgrade(upgrade) => &upgrade.category,
        }
    }
}

/// One side's priced shop.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Catalog {
    /// Units first, then upgrades.
    pub items: Vec<CatalogItem>,
}

impl Catalog {
    /// Looks up an item by id.
    #[must_use]
    pub fn find(&self, id: &str) -> Option<&CatalogItem> {
        self.items.iter().find(|item| item.id().as_str() == id)
    }

    /// Prices the faction items a campaign running `mods` offers, and the shared gun and star-card upgrades unless a mod
    /// adds gear the shop cannot gate, for playing against `enemy`.
    #[must_use]
    pub fn build(faction: &Faction, rules: &ShopRules, balance: &Balance, enemy: &str, mods: &[RequiredMod]) -> Catalog {
        let prices = balance.prices_for(faction.id.as_str(), Some(enemy)).with_mods(mods);
        let units = faction.items.iter().filter(|item| item.offered_with(mods)).map(|item| {
            CatalogItem::Unit(Unit {
                id: item.id.clone(),
                name: item.name.clone(),
                category: item.category,
                cost: Credits::new(prices.purchase_credits(item.id.as_str(), item.category)),
                exact_cost: prices.purchase_exact(item.id.as_str(), item.category),
            })
        });
        let tiered = if RequiredMod::gear_is_limited(mods) { rules.tiered.as_slice() } else { &[] };
        let upgrades = tiered.iter().map(|upgrade| {
            let tiers = upgrade
                .tiers
                .iter()
                .enumerate()
                .map(|(index, rung)| PricedRung {
                    rung: rung.clone(),
                    price: Credits::new(prices.rung_credits(upgrade.id.as_str(), index).unwrap_or_default()),
                    exact_price: prices.rung_exact(upgrade.id.as_str(), index).unwrap_or_default(),
                })
                .collect();
            CatalogItem::Upgrade(Upgrade {
                id: upgrade.id.clone(),
                name: upgrade.name.clone(),
                category: upgrade.category.clone(),
                label_prefix: upgrade.label_prefix.clone(),
                tiers,
            })
        });
        Catalog { items: units.chain(upgrades).collect() }
    }
}

/// Content frozen into a campaign so later file edits never change a running game.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// The galaxy as this matchup plays it.
    pub galaxy: Galaxy,
    /// Faction cards per side.
    pub factions: PerSide<FactionCard>,
    /// Priced shops per side.
    pub catalogs: PerSide<Catalog>,
}

impl Snapshot {
    /// Freezes the content `settings` select.
    ///
    /// # Errors
    /// Returns [`SettingsError`] when the galaxy or a faction is not loaded.
    pub fn build(settings: &Settings, content: &Content) -> Result<Snapshot, SettingsError> {
        let galaxy = content
            .galaxy(settings.galaxy_id.as_str())
            .ok_or_else(|| SettingsError(format!("Galaxy \"{}\" is not loaded", settings.galaxy_id)))?
            .for_matchup(&settings.factions);
        let faction = |side: Side| {
            content
                .faction(settings.factions[side].as_str())
                .ok_or_else(|| SettingsError(format!("Faction \"{}\" is not loaded", settings.factions[side])))
        };
        let definitions = PerSide::new(faction(Side::A)?, faction(Side::B)?);
        let balance = &settings.gameplay;
        let factions = PerSide::from_fn(|side| {
            let own = definitions[side];
            let enemy = definitions[side.opponent()].id.as_str();
            FactionCard {
                id: own.id.clone(),
                name: own.name.clone(),
                ship_cost: Credits::new(balance.prices_for(own.id.as_str(), Some(enemy)).ship_credits()),
            }
        });
        let mods = settings.content_mods();
        let catalogs = PerSide::from_fn(|side| {
            let enemy = definitions[side.opponent()].id.as_str();
            Catalog::build(definitions[side], content.shop_rules(), balance, enemy, &mods)
        });
        Ok(Snapshot { galaxy, factions, catalogs })
    }
}
