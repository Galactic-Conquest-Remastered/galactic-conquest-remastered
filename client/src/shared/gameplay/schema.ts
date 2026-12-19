// Zod schema for shareable gameplay balance, separate from match settings.
import { z } from "zod";
import shippedDefault from "./default.gameplay.json" with { type: "json" };

/** Rounding mode for unit-to-credit conversion. */
export const RoundingModeSchema = z.enum(["up", "nearest", "down"]);

/** Inferred rounding mode. */
export type RoundingMode = z.infer<typeof RoundingModeSchema>;

/** Rounding step: a fixed integer, or "magnitude" (one order of magnitude below the amount: 100s to 10, 1,000s to 100; under 100 to whole credits). */
export const RoundingStepSchema = z.union([z.number().int().min(1), z.literal("magnitude")]);

/** Inferred rounding step. */
export type RoundingStep = z.infer<typeof RoundingStepSchema>;

/** Credit rounding step and mode. */
export const RoundingSchema = z.object({
  step: RoundingStepSchema.default("magnitude"),
  mode: RoundingModeSchema.default("up"),
});

/** Inferred rounding config. */
export type Rounding = z.infer<typeof RoundingSchema>;

/** Fallback unit costs by shop category. */
export const CategoryCostDefaultsSchema = z.object({
  reinforcement: z.number().nonnegative().default(0.1),
  vehicle: z.number().nonnegative().default(0.4),
  hero: z.number().nonnegative().default(1),
});

/** Inferred category cost defaults. */
export type CategoryCostDefaults = z.infer<typeof CategoryCostDefaultsSchema>;

/** Fallback unit costs by shop category for unlock-mode purchases: five times the stock defaults. */
export const UnlockCategoryCostDefaultsSchema = z.object({
  reinforcement: z.number().nonnegative().default(0.5),
  vehicle: z.number().nonnegative().default(2),
  hero: z.number().nonnegative().default(5),
});

/** Count copies vs one-time side unlock. */
export const SpawnModeSchema = z.enum(["count", "unlock"]);

/** Inferred spawn mode. */
export type SpawnMode = z.infer<typeof SpawnModeSchema>;

/** Per-category spawn modes for reinforcements, vehicles, and heroes. */
export const CategoryModesSchema = z.object({
  reinforcement: SpawnModeSchema.default("count"),
  vehicle: SpawnModeSchema.default("count"),
  hero: SpawnModeSchema.default("count"),
});

/** Inferred category spawn modes. */
export type CategoryModes = z.infer<typeof CategoryModesSchema>;

/** Starting counts, unlocks, and upgrade tiers for one side. */
export const SideLoadoutSchema = z.object({
  counts: z.record(z.string(), z.number().int().min(0)).default({}),
  unlocked: z.array(z.string().min(1)).default([]),
  gunTier: z.number().int().min(0).default(0),
  attachmentTier: z.number().int().min(0).default(0),
  starLevel: z.number().int().min(0).default(0),
  starUnlocks: z.number().int().min(0).default(0),
});

/** Inferred per-side loadout. */
export type SideLoadout = z.infer<typeof SideLoadoutSchema>;

/** Fresh empty loadout so side a and side b never share objects. */
function emptySideLoadout(): SideLoadout {
  return {
    counts: {},
    unlocked: [],
    gunTier: 0,
    attachmentTier: 0,
    starLevel: 0,
    starUnlocks: 0,
  };
}

/** Starting loadout for both sides. */
export const LoadoutSchema = z.object({
  a: SideLoadoutSchema.default(() => emptySideLoadout()),
  b: SideLoadoutSchema.default(() => emptySideLoadout()),
});

/** Inferred both-sides loadout. */
export type Loadout = z.infer<typeof LoadoutSchema>;

/** Unit prices for each shop-rules upgrade ladder. */
export const TierPricesSchema = z.object({
  "gun-tier": z.array(z.number().nonnegative()).default([0, 0.3, 0.6, 1, 1.5]),
  "gun-attachments": z.array(z.number().nonnegative()).default([0, 0.25, 0.5, 0.8]),
  "star-level": z.array(z.number().nonnegative()).default([0, 0.2, 0.5, 0.9]),
  "star-unlocks": z.array(z.number().nonnegative()).default([0, 0.4, 0.8, 1.3, 2]),
});

/** Inferred tier unit-price ladders. */
export type TierPrices = z.infer<typeof TierPricesSchema>;

/** Commander election timing and thresholds. */
export const ElectionSettingsSchema = z.object({
  petitionMinimum: z.number().int().min(1).default(3),
  petitionPercent: z.number().int().min(0).max(100).default(25),
  ballotSeconds: z.number().int().min(1).default(30),
  quorumPercent: z.number().int().min(0).max(100).default(40),
  immunityTurns: z.number().int().min(0).default(2),
  callCooldownTurns: z.number().int().min(0).default(1),
  commanderDisconnectGraceSeconds: z.number().int().min(0).max(60).default(5),
});

/** Inferred election settings. */
export type ElectionSettings = z.infer<typeof ElectionSettingsSchema>;

/** Largest pack one purchase can add. */
export const MAX_PACK = 64;
/** Largest per-player step of a pack formula. */
export const MAX_PACK_PER_PLAYER = 16;

/** Pack size line: base + perPlayer * players per side, rounded and kept within 1 to MAX_PACK. */
export const PackFormulaSchema = z.object({
  base: z.number().min(0).max(MAX_PACK),
  perPlayer: z.number().min(0).max(MAX_PACK_PER_PLAYER),
});

export type PackFormula = z.infer<typeof PackFormulaSchema>;

/** Flat bot packs: what one purchase adds to a human side's bot quota, and to an AI side's stock. */
export const BotPacksSchema = z.object({
  reinforcements: z.number().int().min(1).max(MAX_PACK),
  vehicles: z.number().int().min(1).max(MAX_PACK),
});

export type BotPacks = z.infer<typeof BotPacksSchema>;

export const DEFAULT_PACK_SCALING: PackScalingConfig = {
  reinforcements: { base: 8, perPlayer: 0.4 },
  vehicles: { base: 2, perPlayer: 0.15 },
  bots: { reinforcements: 10, vehicles: 4 },
};

/** Lobby-size shop pack formulas (reinforcements and vehicles only; heroes stay 1) and the flat bot packs. */
export const PackScalingConfigSchema = z.object({
  reinforcements: PackFormulaSchema.default(() => ({ ...DEFAULT_PACK_SCALING.reinforcements })),
  vehicles: PackFormulaSchema.default(() => ({ ...DEFAULT_PACK_SCALING.vehicles })),
  bots: BotPacksSchema.default(() => ({ ...DEFAULT_PACK_SCALING.bots })),
});

export type PackScalingConfig = z.infer<typeof PackScalingConfigSchema>;

/** Partial tier ladders permitted inside faction/matchup economy overrides. */
export const PartialTierPricesSchema = z.object({
  "gun-tier": z.array(z.number().nonnegative()).optional(),
  "gun-attachments": z.array(z.number().nonnegative()).optional(),
  "star-level": z.array(z.number().nonnegative()).optional(),
  "star-unlocks": z.array(z.number().nonnegative()).optional(),
});

/** Partial category default overrides for one faction or matchup. */
export const PartialCategoryCostDefaultsSchema = z.object({
  reinforcement: z.number().nonnegative().optional(),
  vehicle: z.number().nonnegative().optional(),
  hero: z.number().nonnegative().optional(),
});

/** Economy overrides scoped to one faction default or `<own>@<enemy>` matchup. */
export const SideEconomyOverrideSchema = z.object({
  startingUnits: z.number().nonnegative().optional(),
  winReward: z.number().nonnegative().optional(),
  lossReward: z.number().nonnegative().optional(),
  defendReward: z.number().nonnegative().optional(),
  shipCost: z.number().nonnegative().optional(),
  categoryDefaults: PartialCategoryCostDefaultsSchema.optional(),
  itemCosts: z.record(z.string(), z.number().nonnegative()).optional(),
  unlockCategoryDefaults: PartialCategoryCostDefaultsSchema.optional(),
  unlockCosts: z.record(z.string(), z.number().nonnegative()).optional(),
  tiers: PartialTierPricesSchema.optional(),
});

export type SideEconomyOverride = z.infer<typeof SideEconomyOverrideSchema>;

const MatchupSelectorKeySchema = z.string().regex(
  /^[^@/]+@[^@/]+$/,
  "Matchup override keys must follow <ownFaction>@<enemyFaction>",
);

/** Top-level keys a full imported gameplay file is expected to carry. */
export const GAMEPLAY_ROOT_KEYS = [
  "scale",
  "rounding",
  "winReward",
  "lossReward",
  "startingUnits",
  "categoryDefaults",
  "itemCosts",
  "shipCost",
  "tiers",
  "modes",
  "packScaling",
  "loadout",
  "turnSeconds",
  "maxShips",
  "elections",
] as const;

/** Default item prices one mod brings, used over the flat item tables in campaigns that run it. */
export const ModCostsSchema = z.object({
  itemCosts: z.record(z.string(), z.number().nonnegative()).default({}),
  unlockCosts: z.record(z.string(), z.number().nonnegative()).default({}),
});

/** Inferred mod price tables. */
export type ModCosts = z.infer<typeof ModCostsSchema>;

/** Parsed gameplay object before full-file vs patch preprocess. */
const GameplayConfigObjectSchema = z.object({
  scale: z.number().positive().default(1000),
  rounding: RoundingSchema.default({ step: "magnitude", mode: "up" }),
  winReward: z.number().nonnegative().default(1),
  lossReward: z.number().nonnegative().default(0.2),
  /** Share of the capture payout a side earns for holding its own world against an attack; 0 pays nothing. */
  defendReward: z.number().nonnegative().default(0.4),
  /** Percent of the capture reward paid for taking a neutral world; no multiplier or bonus applies. */
  conquerPercent: z.number().min(0).max(100).default(50),
  startingUnits: z.number().nonnegative().default(1),
  categoryDefaults: CategoryCostDefaultsSchema.default({
    reinforcement: 0.1,
    vehicle: 0.4,
    hero: 1,
  }),
  itemCosts: z.record(z.string(), z.number().nonnegative()).default({}),
  unlockCategoryDefaults: UnlockCategoryCostDefaultsSchema.default({
    reinforcement: 0.5,
    vehicle: 2,
    hero: 5,
  }),
  unlockCosts: z.record(z.string(), z.number().nonnegative()).default({}),
  /** Per-mod default item prices keyed by mod id; files without the key get the shipped tables. */
  modCosts: z.record(z.string(), ModCostsSchema).default(() => structuredClone(shippedDefault.modCosts)),
  shipCost: z.number().nonnegative().default(1.5),
  /** Multiplies every shop, upgrade, and ship price; payouts are unaffected. */
  priceMultiplier: z.number().positive().default(1),
  tiers: TierPricesSchema.default({
    "gun-tier": [0, 0.3, 0.6, 1, 1.5],
    "gun-attachments": [0, 0.25, 0.5, 0.8],
    "star-level": [0, 0.2, 0.5, 0.9],
    "star-unlocks": [0, 0.4, 0.8, 1.3, 2],
  }),
  factionDefaults: z.record(z.string().min(1), SideEconomyOverrideSchema).default({}),
  matchupOverrides: z.record(MatchupSelectorKeySchema, SideEconomyOverrideSchema).default({}),
  modes: CategoryModesSchema.default({
    reinforcement: "count",
    vehicle: "count",
    hero: "count",
  }),
  packScaling: PackScalingConfigSchema.default(() => ({
    reinforcements: { ...DEFAULT_PACK_SCALING.reinforcements },
    vehicles: { ...DEFAULT_PACK_SCALING.vehicles },
    bots: { ...DEFAULT_PACK_SCALING.bots },
  })),
  loadout: LoadoutSchema.default(() => ({
    a: emptySideLoadout(),
    b: emptySideLoadout(),
  })),
  turnSeconds: z.number().int().min(0).max(3600).default(180),
  maxShips: z.number().int().min(1).max(16).default(3),
  elections: ElectionSettingsSchema.default({
    petitionMinimum: 3,
    petitionPercent: 25,
    ballotSeconds: 30,
    quorumPercent: 40,
    immunityTurns: 2,
    callCooldownTurns: 1,
    commanderDisconnectGraceSeconds: 5,
  }),
});

export type GameplayConfig = z.infer<typeof GameplayConfigObjectSchema>;

/** Shipped default parsed from default.gameplay.json. */
export const DEFAULT_GAMEPLAY: GameplayConfig = GameplayConfigObjectSchema.parse(shippedDefault);

/** Fills omitted keys from the shipped default so a partial host patch keeps item costs. */
export const GameplayConfigSchema = z.preprocess((input) => {
  if (input === undefined || input === null) return DEFAULT_GAMEPLAY;
  if (typeof input !== "object" || Array.isArray(input)) return input;
  if (isFullGameplayConfig(input)) return input;
  return mergeGameplay(DEFAULT_GAMEPLAY, input);
}, GameplayConfigObjectSchema);

/** True when a blob looks like a full imported config rather than a patch. */
export function isFullGameplayConfig(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return GAMEPLAY_ROOT_KEYS.every((key) => key in row);
}

/** Merges a record of numbers where null deletes an override key. */
function mergeNumberRecordPatch(
  current: Record<string, number> | undefined,
  patch: Record<string, unknown>,
): Record<string, number> {
  const next: Record<string, number> = { ...(current ?? {}) };
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) {
      delete next[k];
    } else if (typeof v === "number") {
      next[k] = v;
    }
  }
  return next;
}

/** Merges one faction-default or matchup-override entry; null clears subfields. */
function mergeOverrideRecord(
  current: Record<string, SideEconomyOverride>,
  patch: Record<string, unknown>,
): Record<string, SideEconomyOverride> {
  const next: Record<string, SideEconomyOverride> = { ...current };
  for (const [selector, raw] of Object.entries(patch)) {
    if (raw === null) {
      delete next[selector];
      continue;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const prev = next[selector] ?? {};
    const src = raw as Record<string, unknown>;
    const merged: Record<string, unknown> = { ...prev };
    for (const [field, val] of Object.entries(src)) {
      if (val === undefined) continue;
      if (val === null) {
        delete merged[field];
        continue;
      }
      if (
        (field === "categoryDefaults" ||
          field === "itemCosts" ||
          field === "unlockCategoryDefaults" ||
          field === "unlockCosts") &&
        typeof val === "object" &&
        !Array.isArray(val)
      ) {
        merged[field] = mergeNumberRecordPatch(
          prev[field] as Record<string, number> | undefined,
          val as Record<string, unknown>,
        );
        continue;
      }
      if (field === "tiers" && typeof val === "object" && !Array.isArray(val)) {
        const tierNext: Record<string, unknown> = { ...(prev.tiers ?? {}) };
        for (const [tk, tv] of Object.entries(val as Record<string, unknown>)) {
          if (tv === null) delete tierNext[tk];
          else if (tv !== undefined) tierNext[tk] = tv;
        }
        merged.tiers = tierNext;
        continue;
      }
      merged[field] = val;
    }
    next[selector] = merged as SideEconomyOverride;
  }
  return next;
}

/** Merges per-mod price tables: null deletes a mod's table, and its item tables merge like the flat ones. */
function mergeModCosts(
  current: Record<string, ModCosts>,
  patch: Record<string, unknown>,
): Record<string, ModCosts> {
  const next: Record<string, ModCosts> = { ...current };
  for (const [id, raw] of Object.entries(patch)) {
    if (raw === null) {
      delete next[id];
      continue;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const tables = raw as Record<string, unknown>;
    const base = next[id] ?? { itemCosts: {}, unlockCosts: {} };
    const merged = { ...base };
    for (const table of ["itemCosts", "unlockCosts"] as const) {
      const fields = tables[table];
      if (fields && typeof fields === "object" && !Array.isArray(fields)) {
        merged[table] = mergeNumberRecordPatch(base[table], fields as Record<string, unknown>);
      }
    }
    next[id] = merged;
  }
  return next;
}

/** Deep-merges a gameplay patch onto a validated config, then re-parses. */
export function mergeGameplay(
  current: GameplayConfig,
  patch: unknown,
): GameplayConfig {
  if (patch === undefined || patch === null) return current;
  if (typeof patch !== "object" || Array.isArray(patch)) {
    return GameplayConfigObjectSchema.parse(patch);
  }
  if (isFullGameplayConfig(patch)) {
    return GameplayConfigObjectSchema.parse(patch);
  }
  const src = patch as Record<string, unknown>;
  const next: Record<string, unknown> = { ...current };
  for (const [key, value] of Object.entries(src)) {
    if (value === undefined) continue;
    if (
      key === "rounding" ||
      key === "categoryDefaults" ||
      key === "unlockCategoryDefaults" ||
      key === "modes" ||
      key === "elections"
    ) {
      next[key] = {
        ...(current[key as keyof GameplayConfig] as Record<string, unknown>),
        ...(value as Record<string, unknown>),
      };
      continue;
    }
    if ((key === "itemCosts" || key === "unlockCosts") && value && typeof value === "object" && !Array.isArray(value)) {
      next[key] = mergeNumberRecordPatch(current[key], value as Record<string, unknown>);
      continue;
    }
    if (key === "modCosts" && value && typeof value === "object" && !Array.isArray(value)) {
      next.modCosts = mergeModCosts(current.modCosts, value as Record<string, unknown>);
      continue;
    }
    if (key === "tiers" && value && typeof value === "object" && !Array.isArray(value)) {
      next.tiers = { ...current.tiers, ...(value as Record<string, number[]>) };
      continue;
    }
    if (key === "factionDefaults" && value && typeof value === "object" && !Array.isArray(value)) {
      next.factionDefaults = mergeOverrideRecord(
        current.factionDefaults,
        value as Record<string, unknown>,
      );
      continue;
    }
    if (key === "matchupOverrides" && value && typeof value === "object" && !Array.isArray(value)) {
      next.matchupOverrides = mergeOverrideRecord(
        current.matchupOverrides,
        value as Record<string, unknown>,
      );
      continue;
    }
    if (key === "loadout" && value && typeof value === "object" && !Array.isArray(value)) {
      next.loadout = mergeLoadout(current.loadout, value as Record<string, unknown>);
      continue;
    }
    if (key === "packScaling" && value && typeof value === "object" && !Array.isArray(value)) {
      // Each object (category formulas, bot packs) merges its own fields; a retired `tiers` list is ignored.
      const patchPack = value as Record<string, unknown>;
      const objectPatch = <K extends "reinforcements" | "vehicles" | "bots">(field: K) => {
        const part = patchPack[field];
        return part && typeof part === "object" && !Array.isArray(part)
          ? { ...current.packScaling[field], ...(part as Record<string, unknown>) }
          : { ...current.packScaling[field] };
      };
      next.packScaling = {
        reinforcements: objectPatch("reinforcements"),
        vehicles: objectPatch("vehicles"),
        bots: objectPatch("bots"),
      };
      continue;
    }
    next[key] = value;
  }
  return GameplayConfigObjectSchema.parse(next);
}

/** Merges per-side loadout patches; arrays replace when provided. */
function mergeLoadout(
  current: Loadout,
  patch: Record<string, unknown>,
): Loadout {
  const mergeSide = (side: "a" | "b"): SideLoadout => {
    const row = patch[side];
    if (!row || typeof row !== "object" || Array.isArray(row)) return current[side];
    const src = row as Record<string, unknown>;
    const counts =
      src.counts && typeof src.counts === "object" && !Array.isArray(src.counts)
        ? { ...current[side].counts, ...(src.counts as Record<string, number>) }
        : current[side].counts;
    const unlocked = Array.isArray(src.unlocked)
      ? src.unlocked.filter((id): id is string => typeof id === "string")
      : current[side].unlocked;
    return SideLoadoutSchema.parse({
      ...current[side],
      ...src,
      counts,
      unlocked,
    });
  };
  return { a: mergeSide("a"), b: mergeSide("b") };
}
