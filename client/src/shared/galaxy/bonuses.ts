// Zod schemas and helpers for capturable-planet economy, ship, and shop bonuses.
import { z } from "zod";

/** Kebab-case shop catalog or upgrade id shared by shop-tied planet bonuses. */
const ShopItemIdSchema = z
  .string()
  .min(1)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

/** Kebab-case faction id for optional per-faction bonus scoping. */
const FactionIdSchema = z
  .string()
  .min(1)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

/** Optional non-empty list of faction ids; omitted means all factions. */
const BonusFactionsSchema = z.array(FactionIdSchema).min(1);

/** Adds `percent` of the payout to every ground battle payout the owner earns, anywhere. */
export const BattleIncomeBonusSchema = z
  .object({
    type: z.literal("battle-income"),
    percent: z.number().int().min(1).max(100),
    factions: BonusFactionsSchema.optional(),
  })
  .strict();

/** Sells ships to the owner, `percent` off (0 = full price); also a respawn site for the owner's last ship. */
export const ShipyardBonusSchema = z
  .object({
    type: z.literal("shipyard"),
    percent: z.number().int().min(0).max(100),
    factions: BonusFactionsSchema.optional(),
  })
  .strict();

/** Pays the owner `units` credit units (1 = one base capture reward) at the end of every turn. */
export const TradeHubBonusSchema = z
  .object({
    type: z.literal("trade-hub"),
    units: z.number().positive(),
    factions: BonusFactionsSchema.optional(),
  })
  .strict();

/**
 * Makes every pack the owner buys of one shop unit bigger: by `percent` (the percents of several centers add up),
 * or by the older flat `amount` of spawns.
 */
export const RecruitmentCenterBonusSchema = z
  .object({
    type: z.literal("recruitment-center"),
    itemId: ShopItemIdSchema,
    percent: z.number().int().min(1).max(100).optional(),
    amount: z.number().int().min(1).optional(),
    factions: BonusFactionsSchema.optional(),
  })
  .strict()
  .refine((row) => (row.percent === undefined) !== (row.amount === undefined), "A recruitment center takes percent or amount");

/** Shop discounts cut the owning side's price for one catalog or upgrade id. */
export const ShopDiscountBonusSchema = z
  .object({
    type: z.literal("shop-discount"),
    itemId: ShopItemIdSchema,
    percent: z.number().int().min(1).max(100),
    factions: BonusFactionsSchema.optional(),
  })
  .strict();

/** If any planet lists this, the shop row stays locked until that planet is owned. With `free`, holding it also unlocks an unlock-mode unit for good. */
export const UnlockBonusSchema = z
  .object({
    type: z.literal("unlock"),
    itemId: ShopItemIdSchema,
    free: z.boolean().optional(),
    factions: BonusFactionsSchema.optional(),
  })
  .strict();

/**
 * While owned, this planet adds free stock of a shop row: `packs` purchases' worth, or the older exact count `qty`.
 * A row with neither grants one.
 */
export const GrantBonusSchema = z
  .object({
    type: z.literal("grant"),
    itemId: ShopItemIdSchema,
    packs: z.number().int().min(1).optional(),
    qty: z.number().int().min(1).optional(),
    factions: BonusFactionsSchema.optional(),
  })
  .strict()
  .refine((row) => row.packs === undefined || row.qty === undefined, "A grant takes packs or qty, not both");

/** True for the shop categories sold in packs, where a grant counts packs. */
export function soldInPacks(category: string): boolean {
  return category === "reinforcements" || category === "vehicles";
}

/** A unit name in the plural, keeping any "(Faction)" suffix last. */
export function pluralName(name: string): string {
  const [, base = name, suffix = ""] = /^(.*?)( \(.*\))?$/.exec(name) ?? [];
  if (/[^aeiou]y$/i.test(base)) return `${base.slice(0, -1)}ies${suffix}`;
  return `${base}${/(s|x|ch|sh)$/i.test(base) ? "es" : "s"}${suffix}`;
}

/** "1 pack" or "3 packs", or with a unit name "3 Jump Trooper packs". */
export function packCount(packs: number, unit?: string): string {
  return `${packs} ${unit ? `${unit} ` : ""}${packs === 1 ? "pack" : "packs"}`;
}

/** One planet bonus row; extend the union to add new bonus kinds. */
export const PlanetBonusSchema = z.discriminatedUnion("type", [
  BattleIncomeBonusSchema,
  ShipyardBonusSchema,
  TradeHubBonusSchema,
  RecruitmentCenterBonusSchema,
  ShopDiscountBonusSchema,
  UnlockBonusSchema,
  GrantBonusSchema,
]);

export type PlanetBonus = z.infer<typeof PlanetBonusSchema>;

/** Reads discount, unlock, and grant amounts and optional faction scopes from planet bonus rows. */
export class Bonuses {
  private static _instance: Bonuses | undefined;

  private constructor() {}

  /** Shared planet-bonus helper instance. */
  static get instance(): Bonuses {
    Bonuses._instance ??= new Bonuses();
    return Bonuses._instance;
  }

  /** True when a bonus has no faction restriction or includes `factionId`. */
  appliesToFaction(bonus: Pick<PlanetBonus, "factions">, factionId?: string): boolean {
    if (!bonus.factions || bonus.factions.length === 0) return true;
    if (!factionId) return true;
    return bonus.factions.includes(factionId);
  }

  /** True when a bonus is unscoped or at least one playing faction is in scope. */
  isPlayingInMatch(
    bonus: Pick<PlanetBonus, "factions">,
    playing?: { a: string; b: string },
  ): boolean {
    if (!playing || !bonus.factions || bonus.factions.length === 0) return true;
    return bonus.factions.includes(playing.a) || bonus.factions.includes(playing.b);
  }

  /** Filters bonus rows to those applying to `factionId`. */
  forFaction<T extends Pick<PlanetBonus, "factions">>(
    rows: readonly T[],
    factionId?: string,
  ): T[] {
    if (!factionId) return [...rows];
    return rows.filter((row) => this.appliesToFaction(row, factionId));
  }

  /** Filters bonus rows to those visible/active for the playing `factions` pair. */
  forMatch<T extends Pick<PlanetBonus, "factions">>(
    rows: readonly T[],
    playing?: { a: string; b: string },
  ): T[] {
    if (!playing) return [...rows];
    return rows.filter((row) => this.isPlayingInMatch(row, playing));
  }

  /** Combined percent off one shop id, capped at 100. */
  percentOff(rows: PlanetBonus[], itemId: string, factionId?: string): number {
    let total = 0;
    for (const row of this.forFaction(rows, factionId)) {
      if (row.type === "shop-discount" && row.itemId === itemId) total += row.percent;
    }
    return Math.min(100, Math.max(0, total));
  }

  /** True when these rows include an unlock gate for `itemId`. */
  hasUnlock(rows: PlanetBonus[], itemId: string, factionId?: string): boolean {
    return this.forFaction(rows, factionId).some(
      (row) => row.type === "unlock" && row.itemId === itemId,
    );
  }

  /** Extra spawns, copies or rungs granted while these rows are active, with `packSize` in each granted pack. */
  grantedQty(rows: PlanetBonus[], itemId: string, factionId?: string, packSize = 1): number {
    let total = 0;
    for (const row of this.forFaction(rows, factionId)) {
      if (row.type === "grant" && row.itemId === itemId) {
        total += row.packs === undefined ? (row.qty ?? 1) : row.packs * packSize;
      }
    }
    return total;
  }

  /** Applies a percent off a catalog price; positive prices stay at least 1. */
  priceAfter(base: number, percent: number): number {
    if (base <= 0 || percent <= 0) return base;
    const cut = Math.min(100, percent);
    return Math.max(1, Math.floor((base * (100 - cut)) / 100));
  }
}
