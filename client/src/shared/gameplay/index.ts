// Public gameplay-config module: schema, rounding, payout, and spawn modes.
export {
  CategoryCostDefaultsSchema,
  CategoryModesSchema,
  DEFAULT_GAMEPLAY,
  DEFAULT_PACK_SCALING,
  ElectionSettingsSchema,
  GAMEPLAY_ROOT_KEYS,
  GameplayConfigSchema,
  LoadoutSchema,
  MAX_PACK,
  MAX_PACK_PER_PLAYER,
  PackFormulaSchema,
  PackScalingConfigSchema,
  PartialCategoryCostDefaultsSchema,
  PartialTierPricesSchema,
  RoundingModeSchema,
  RoundingSchema,
  SideEconomyOverrideSchema,
  SideLoadoutSchema,
  SpawnModeSchema,
  TierPricesSchema,
  isFullGameplayConfig,
  mergeGameplay,
} from "./schema.js";
export type {
  CategoryCostDefaults,
  CategoryModes,
  ElectionSettings,
  GameplayConfig,
  Loadout,
  PackFormula,
  PackScalingConfig,
  Rounding,
  RoundingMode,
  SideEconomyOverride,
  SideLoadout,
  SpawnMode,
  TierPrices,
} from "./schema.js";
export { Economy } from "./economy.js";
export { PackScaling } from "./packScaling.js";
export { BattlePayout } from "./payout.js";
export type { BattlePayoutInput, BattlePayoutResult } from "./payout.js";
export { SpawnModes } from "./spawn.js";
