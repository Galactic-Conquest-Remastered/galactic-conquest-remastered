//! Galactic Conquest content: galaxies, factions, shop rules, balance, and battle catalogs.
//!
//! Everything here is data parsed from JSON and checked before a campaign uses it. The crate does
//! no file I/O; callers hand it file text, so the server, tests, and tools share one parser.

mod balance;
mod battle_link;
mod bonus;
mod era_lock;
mod faction;
mod galaxy;
mod defaults;
mod ioi;
mod issue;
mod kits;
mod library;
mod map_catalog;
mod native_worlds;
mod playable;
mod shop_rules;
mod side;
mod slug;
mod supremacy;
mod unlocks;
mod unsupported;

pub use balance::{
    Balance, BotPacks, CategoryCostOverride, CategoryCosts, CategoryModes, EconomyOverride, ElectionRules, Loadout,
    PackFormula, PackScaling, PatchError, Payout, PayoutInput, Prices, Rounding, RoundingMode, SpawnMode, Step,
    TierPriceOverride, TierPrices,
};
pub use battle_link::{BattleLink, WeightedOption, parse_fixed, parse_link, roll_weighted};
pub use bonus::{
    Bonus, Granted, battle_income_percent, granted_of, has_shipyard, has_unlock, percent_off, price_after, recruited_pack,
    ship_percent_off, trade_units,
};
pub use era_lock::{EraLock, EraLocks, NoSupportedBattle, supported};
pub use faction::{Faction, FactionKyber, Item, ItemCategory, ItemKits, TrooperClass, parse_faction};
pub use galaxy::{
    CapitalOverride, EraFallback, FleetStartOverride, Galaxy, Layout, Look, MIN_PLANET_SEPARATION, MatchupOverride, OwnerOverride, Planet, PlanetId,
    PlanetOverride, parse_galaxy,
};
pub use defaults::default_galaxy_id;
pub use ioi::Ioi;
pub use issue::Issue;
pub use kits::KitRules;
pub use library::{Content, ContentError, ContentFiles, Entry, Skipped, Source, TextFile};
pub use map_catalog::{HERO_ONLY_MODES, MapCatalog, MapMode};
pub use native_worlds::{Era, NativeRemap, NativeWorlds, World};
pub use playable::Playable;
pub use shop_rules::{Category, Rung, ShopRules, Upgrade, parse_shop_rules};
pub use side::{PerSide, Side};
pub use slug::{Slug, SlugError, is_slug};
pub use supremacy::Supremacy;
pub use unlocks::{
    AttachmentMod, Attachments, CardKind, Gun, StarCard, UnlockTiers, WeaponTiers, parse_unlock_tiers, parse_weapon_tiers,
};
