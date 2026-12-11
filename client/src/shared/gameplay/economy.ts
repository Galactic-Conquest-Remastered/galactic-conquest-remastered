// Converts gameplay units into integer credits using one rounding pass.
import type { FactionItemCategory } from "../faction/sharedRules.js";
import type {
  GameplayConfig,
  Rounding,
  SideEconomyOverride,
  TierPrices,
} from "./schema.js";

type SideEconomyOverrideLike = SideEconomyOverride;

/** Shop category to gameplay.categoryDefaults key. */
const CATEGORY_KEY: Record<FactionItemCategory, keyof GameplayConfig["categoryDefaults"]> = {
  reinforcements: "reinforcement",
  vehicles: "vehicle",
  heroes: "hero",
};

/** The item and category tables one price lookup reads: stock or unlock. */
type CostTable = {
  items: "itemCosts" | "unlockCosts";
  categories: "categoryDefaults" | "unlockCategoryDefaults";
};

/** Content mods a campaign runs; a running mod's default prices replace the flat item tables. */
export type ContentMods = { battlefrontPlus: boolean };

/** Mod ids of `ContentMods` flags, as `gameplay.modCosts` keys them. */
const MOD_IDS: Record<keyof ContentMods, string> = { battlefrontPlus: "battlefront-plus" };

/** Count-mode stock prices. */
const STOCK_TABLE: CostTable = { items: "itemCosts", categories: "categoryDefaults" };

/** Unlock-mode prices. */
const UNLOCK_TABLE: CostTable = { items: "unlockCosts", categories: "unlockCategoryDefaults" };

/** Rung counts from content/factions/shop-rules.json; a mismatch is an error. */
const SHOP_RULES_TIER_LENGTHS: Record<keyof TierPrices, number> = {
  "gun-tier": 5,
  "gun-attachments": 4,
  "star-level": 4,
  "star-unlocks": 5,
};

/** Rounds unit amounts and looks up item/tier costs from a gameplay config. */
export class Economy {
  private static _instance: Economy | undefined;

  private constructor() {}

  /** Shared economy helper. */
  static get instance(): Economy {
    Economy._instance ??= new Economy();
    return Economy._instance;
  }

  /** Step for one amount: the fixed step, or one order of magnitude below the amount (under 100 is whole credits). */
  stepFor(credits: number, rounding: Rounding): number {
    if (rounding.step !== "magnitude") return rounding.step;
    const abs = Math.abs(credits);
    if (abs < 100) return 1;
    let step = 10;
    while (abs >= step * 100) step *= 10;
    return step;
  }

  /** Rounds a credit amount with step/mode; nonzero results stay at least one step. */
  roundAmount(credits: number, rounding: Rounding): number {
    if (!Number.isFinite(credits) || credits === 0) return 0;
    const sign = credits < 0 ? -1 : 1;
    const abs = Math.abs(credits);
    const step = this.stepFor(abs, rounding);
    const ratio = abs / step;
    let steps: number;
    switch (rounding.mode) {
      case "up":
        steps = Math.ceil(ratio - 1e-9);
        break;
      case "down":
        steps = Math.floor(ratio + 1e-9);
        break;
      case "nearest":
        steps = Math.round(ratio);
        break;
    }
    let result = steps * step;
    if (result === 0) result = step;
    return sign * result;
  }

  /** Credits for `units * scale`, rounded once. */
  round(units: number, config: Pick<GameplayConfig, "scale" | "rounding">): number {
    if (!Number.isFinite(units) || units === 0) return 0;
    return this.roundAmount(units * config.scale, config.rounding);
  }

  /** Canonical matchup override key `<ownFaction>@<enemyFaction>`. */
  matchupKey(factionId: string, enemyFactionId: string): string {
    return `${factionId}@${enemyFactionId}`;
  }

  /** Ordered layers for one faction (and optional opponent) with matchup > faction > global precedence. */
  private overrideLayers(
    config: GameplayConfig,
    factionId?: string,
    enemyFactionId?: string,
  ): readonly SideEconomyOverrideLike[] {
    const layers: SideEconomyOverrideLike[] = [];
    if (factionId && enemyFactionId) {
      const matchup = config.matchupOverrides[this.matchupKey(factionId, enemyFactionId)];
      if (matchup) layers.push(matchup);
    }
    if (factionId) {
      const faction = config.factionDefaults[factionId];
      if (faction) layers.push(faction);
    }
    return layers;
  }

  /** Stock (count-mode) unit cost for one faction item with matchup > faction default > running mod > flat selector > global fallback. */
  itemUnits(
    factionId: string,
    itemId: string,
    category: FactionItemCategory,
    config: GameplayConfig,
    enemyFactionId?: string,
    mods?: ContentMods,
  ): number {
    return this.unitsIn(STOCK_TABLE, factionId, itemId, category, config, enemyFactionId, mods);
  }

  /** Unlock-mode unit cost for one faction item, layered like `itemUnits` over the unlock tables. */
  unlockUnits(
    factionId: string,
    itemId: string,
    category: FactionItemCategory,
    config: GameplayConfig,
    enemyFactionId?: string,
    mods?: ContentMods,
  ): number {
    return this.unitsIn(UNLOCK_TABLE, factionId, itemId, category, config, enemyFactionId, mods);
  }

  /** True when a shop category is bought as a one-time permanent unlock. */
  isUnlock(category: FactionItemCategory, config: GameplayConfig): boolean {
    return config.modes[CATEGORY_KEY[category]] === "unlock";
  }

  /** Configured unit cost of one purchase (before the price multiplier): the unlock cost in unlock mode, else the stock cost. */
  purchaseUnits(
    factionId: string,
    itemId: string,
    category: FactionItemCategory,
    config: GameplayConfig,
    enemyFactionId?: string,
    mods?: ContentMods,
  ): number {
    const table = this.isUnlock(category, config) ? UNLOCK_TABLE : STOCK_TABLE;
    return this.unitsIn(table, factionId, itemId, category, config, enemyFactionId, mods);
  }

  /** Layered unit cost of one item from the stock or the unlock tables. */
  private unitsIn(
    table: CostTable,
    factionId: string,
    itemId: string,
    category: FactionItemCategory,
    config: GameplayConfig,
    enemyFactionId?: string,
    mods?: ContentMods,
  ): number {
    const flat = config[table.items];
    const catKey = CATEGORY_KEY[category];
    if (enemyFactionId) {
      const matchup = config.matchupOverrides[this.matchupKey(factionId, enemyFactionId)];
      const matchupItem = matchup?.[table.items]?.[itemId];
      if (typeof matchupItem === "number") return matchupItem;
      const flatMatchup = flat[`${factionId}@${enemyFactionId}/${itemId}`];
      if (typeof flatMatchup === "number") return flatMatchup;
      const matchupCat = matchup?.[table.categories]?.[catKey];
      if (typeof matchupCat === "number") return matchupCat;
    }
    const factionDef = config.factionDefaults[factionId];
    const factionItem = factionDef?.[table.items]?.[itemId];
    if (typeof factionItem === "number") return factionItem;
    const qualified = flat[`${factionId}/${itemId}`];
    if (typeof qualified === "number") return qualified;
    const factionCat = factionDef?.[table.categories]?.[catKey];
    if (typeof factionCat === "number") return factionCat;
    for (const flag of Object.keys(MOD_IDS) as (keyof ContentMods)[]) {
      const modItem = mods?.[flag] ? config.modCosts[MOD_IDS[flag]]?.[table.items][itemId] : undefined;
      if (typeof modItem === "number") return modItem;
    }
    const byId = flat[itemId];
    if (typeof byId === "number") return byId;
    return config[table.categories][catKey];
  }

  /** Rounded shop credits for one purchase of a faction item in its category's mode. */
  creditsForItem(
    factionId: string,
    itemId: string,
    category: FactionItemCategory,
    config: GameplayConfig,
    enemyFactionId?: string,
    mods?: ContentMods,
  ): number {
    return this.round(
      this.purchaseUnits(factionId, itemId, category, config, enemyFactionId, mods) * config.priceMultiplier,
      config,
    );
  }

  /** Effective ship unit cost for a faction / matchup. */
  shipUnits(
    config: GameplayConfig,
    factionId?: string,
    enemyFactionId?: string,
  ): number {
    for (const layer of this.overrideLayers(config, factionId, enemyFactionId)) {
      if (typeof layer.shipCost === "number") return layer.shipCost;
    }
    return config.shipCost;
  }

  /** Rounded ship-build credits. */
  creditsForShip(
    config: GameplayConfig,
    factionId?: string,
    enemyFactionId?: string,
  ): number {
    return this.round(this.shipUnits(config, factionId, enemyFactionId) * config.priceMultiplier, config);
  }

  /** Effective win reward units for a faction / matchup. */
  winRewardUnits(
    config: GameplayConfig,
    factionId?: string,
    enemyFactionId?: string,
  ): number {
    for (const layer of this.overrideLayers(config, factionId, enemyFactionId)) {
      if (typeof layer.winReward === "number") return layer.winReward;
    }
    return config.winReward;
  }

  /** Effective loss reward units for a faction / matchup. */
  lossRewardUnits(
    config: GameplayConfig,
    factionId?: string,
    enemyFactionId?: string,
  ): number {
    for (const layer of this.overrideLayers(config, factionId, enemyFactionId)) {
      if (typeof layer.lossReward === "number") return layer.lossReward;
    }
    return config.lossReward;
  }

  /** Effective tier unit-price ladder for one tier id and optional faction/matchup. */
  tierLadder(
    tierId: string,
    config: GameplayConfig,
    factionId?: string,
    enemyFactionId?: string,
  ): readonly number[] {
    for (const layer of this.overrideLayers(config, factionId, enemyFactionId)) {
      const override = layer.tiers?.[tierId as keyof TierPrices];
      if (override) return override;
    }
    const ladder = config.tiers[tierId as keyof TierPrices];
    if (!ladder) {
      throw new Error(`Gameplay config is missing tier ladder "${tierId}"`);
    }
    return ladder;
  }

  /** Exact (unrounded) shop credits for one purchase of a faction item; the base shop discounts cut. */
  exactCreditsForItem(
    factionId: string,
    itemId: string,
    category: FactionItemCategory,
    config: GameplayConfig,
    enemyFactionId?: string,
  ): number {
    return this.purchaseUnits(factionId, itemId, category, config, enemyFactionId) * config.priceMultiplier * config.scale;
  }

  /** Rounded credits for one shop-rules tier index. */
  creditsForTier(
    tierId: string,
    index: number,
    config: GameplayConfig,
    factionId?: string,
    enemyFactionId?: string,
  ): number {
    return this.round(this.tierUnits(tierId, index, config, factionId, enemyFactionId) * config.priceMultiplier, config);
  }

  /** Exact (unrounded) credits for one shop-rules tier index; the base shop discounts cut. */
  exactCreditsForTier(
    tierId: string,
    index: number,
    config: GameplayConfig,
    factionId?: string,
    enemyFactionId?: string,
  ): number {
    return this.tierUnits(tierId, index, config, factionId, enemyFactionId) * config.priceMultiplier * config.scale;
  }

  /** Unit price for one shop-rules tier index; throws when the ladder does not match shop-rules.json. */
  private tierUnits(
    tierId: string,
    index: number,
    config: GameplayConfig,
    factionId?: string,
    enemyFactionId?: string,
  ): number {
    const expected = SHOP_RULES_TIER_LENGTHS[tierId as keyof TierPrices];
    const ladder = this.tierLadder(tierId, config, factionId, enemyFactionId);
    if (expected != null && ladder.length !== expected) {
      throw new Error(
        `Gameplay config "${tierId}" has ${ladder.length} rungs; shop-rules.json has ${expected}`,
      );
    }
    if (index < 0 || index >= ladder.length) {
      throw new Error(
        `Gameplay config "${tierId}" has no rung ${index} (${ladder.length} rungs; shop-rules.json has ${expected ?? "unknown"})`,
      );
    }
    return ladder[index]!;
  }

  /** Effective starting treasury units for one faction / matchup. */
  startingUnitAmount(
    config: GameplayConfig,
    factionId?: string,
    enemyFactionId?: string,
  ): number {
    for (const layer of this.overrideLayers(config, factionId, enemyFactionId)) {
      if (typeof layer.startingUnits === "number") return layer.startingUnits;
    }
    return config.startingUnits;
  }

  /** Starting treasury credits from startingUnits. */
  startingCredits(
    config: GameplayConfig,
    factionId?: string,
    enemyFactionId?: string,
  ): number {
    return this.round(
      this.startingUnitAmount(config, factionId, enemyFactionId),
      config,
    );
  }

  /** Percent of an exact credit amount, rounded once; nonzero stays at least one step. */
  percentOf(credits: number, percent: number, rounding: Rounding): number {
    if (credits <= 0 || percent <= 0) return 0;
    return this.roundAmount((credits * percent) / 100, rounding);
  }
}
