// Host campaign settings and balance as the server sends them (mirrors gc-domain settings.rs and gc-content balance).
import { z } from "zod";
import { CountSchema, SlugSchema, perSide } from "./primitives.js";

const UnitsSchema = z.number().nonnegative();
const UnitMapSchema = z.record(z.string(), UnitsSchema);

/** One mod in the campaign's server-scope mod list, as the mod file names it. */
export const ModEntrySchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  fileSize: z.number().int().nonnegative().optional(),
});
export type ModEntry = z.infer<typeof ModEntrySchema>;

export const WinConditionSchema = z.enum(["all-planets", "capital"]);
export type WinCondition = z.infer<typeof WinConditionSchema>;

export const LateJoinSchema = z.enum(["auto-balance", "player-chooses"]);
export type LateJoin = z.infer<typeof LateJoinSchema>;

export const BattleSizeSchema = z.enum(["vanilla", "custom"]);
export type BattleSize = z.infer<typeof BattleSizeSchema>;

export const BotDifficultySchema = z.enum(["padawan", "knight", "master"]);

const CategoryCostsSchema = z.object({ reinforcement: UnitsSchema, vehicle: UnitsSchema, hero: UnitsSchema });

const TierPricesSchema = z.object({
  "gun-tier": z.array(UnitsSchema),
  "gun-attachments": z.array(UnitsSchema),
  "star-level": z.array(UnitsSchema),
  "star-unlocks": z.array(UnitsSchema),
});

const EconomyOverrideSchema = z.object({
  startingUnits: UnitsSchema.optional(),
  winReward: UnitsSchema.optional(),
  lossReward: UnitsSchema.optional(),
  defendReward: UnitsSchema.optional(),
  shipCost: UnitsSchema.optional(),
  categoryDefaults: CategoryCostsSchema.partial().optional(),
  itemCosts: UnitMapSchema.optional(),
  unlockCategoryDefaults: CategoryCostsSchema.partial().optional(),
  unlockCosts: UnitMapSchema.optional(),
  tiers: TierPricesSchema.partial().optional(),
});

const SpawnModeSchema = z.enum(["count", "unlock"]);

const LoadoutSchema = z.object({
  counts: z.record(z.string(), CountSchema),
  unlocked: z.array(z.string()),
  gunTier: CountSchema,
  attachmentTier: CountSchema,
  starLevel: CountSchema,
  starUnlocks: CountSchema,
});

const ElectionRulesSchema = z.object({
  petitionMinimum: CountSchema,
  petitionPercent: CountSchema,
  ballotSeconds: CountSchema,
  quorumPercent: CountSchema,
  immunityTurns: CountSchema,
  callCooldownTurns: CountSchema,
  commanderDisconnectGraceSeconds: CountSchema,
});

/** Campaign balance (`settings.gameplay`). */
export const BalanceSchema = z.object({
  scale: z.number().positive(),
  rounding: z.object({
    step: z.union([z.literal("magnitude"), z.number().int().positive()]),
    mode: z.enum(["up", "nearest", "down"]),
  }),
  winReward: UnitsSchema,
  lossReward: UnitsSchema,
  defendReward: UnitsSchema,
  conquerPercent: z.number().min(0).max(100),
  startingUnits: UnitsSchema,
  categoryDefaults: CategoryCostsSchema,
  itemCosts: UnitMapSchema,
  unlockCategoryDefaults: CategoryCostsSchema,
  unlockCosts: UnitMapSchema,
  modCosts: z.record(z.string(), z.object({ itemCosts: UnitMapSchema, unlockCosts: UnitMapSchema })),
  shipCost: UnitsSchema,
  priceMultiplier: z.number().positive(),
  tiers: TierPricesSchema,
  factionDefaults: z.record(z.string(), EconomyOverrideSchema),
  matchupOverrides: z.record(z.string(), EconomyOverrideSchema),
  modes: z.object({ reinforcement: SpawnModeSchema, vehicle: SpawnModeSchema, hero: SpawnModeSchema }),
  packScaling: z.object({
    reinforcements: z.object({ base: z.number(), perPlayer: z.number() }),
    vehicles: z.object({ base: z.number(), perPlayer: z.number() }),
    bots: z.object({ reinforcements: CountSchema, vehicles: CountSchema }),
  }),
  loadout: perSide(LoadoutSchema),
  turnSeconds: CountSchema,
  maxShips: CountSchema,
  elections: ElectionRulesSchema,
});
export type Balance = z.infer<typeof BalanceSchema>;

/** Everything the host chooses for a campaign. */
export const SettingsSchema = z.object({
  name: z.string(),
  factions: perSide(SlugSchema),
  expandedMaps: z.boolean(),
  galaxyId: SlugSchema,
  winCondition: WinConditionSchema,
  maxPlayers: CountSchema,
  battleSize: BattleSizeSchema,
  lateJoin: LateJoinSchema,
  allowAiReinforcements: z.boolean(),
  botFillTeams: z.boolean(),
  botFillCapacity: z.boolean(),
  botDifficulty: BotDifficultySchema,
  cruelAi: z.boolean(),
  debugSkipBattles: z.boolean(),
  shopEnabled: z.boolean(),
  /** Battle losses in a row that give a side the comeback bonus until it next wins; 0 is off. */
  comebackAfterLosses: CountSchema,
  mods: z.array(ModEntrySchema),
  gameplay: BalanceSchema,
});
export type Settings = z.infer<typeof SettingsSchema>;
