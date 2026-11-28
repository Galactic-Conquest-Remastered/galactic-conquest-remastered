// Unlock vs count spawn modes for reinforcements, vehicles, and heroes.
import type { GameplayConfig, SpawnMode } from "./schema.js";

/** Shop category to gameplay.modes key. */
const MODE_BY_CATEGORY: Record<string, keyof GameplayConfig["modes"]> = {
  reinforcements: "reinforcement",
  vehicles: "vehicle",
  heroes: "hero",
};

/** Reads category spawn modes and the unlimited-budget sentinel (omit the cap). */
export class SpawnModes {
  private static _instance: SpawnModes | undefined;

  private constructor() {}

  /** Shared spawn-mode helper. */
  static get instance(): SpawnModes {
    SpawnModes._instance ??= new SpawnModes();
    return SpawnModes._instance;
  }

  /** Count or unlock for a shop category; upgrades stay count. */
  modeFor(category: string, config: GameplayConfig): SpawnMode {
    const key = MODE_BY_CATEGORY[category];
    if (!key) return "count";
    return config.modes[key];
  }

  /** True when this category is side-wide unlock (bought once, then unlimited). */
  isUnlock(category: string, config: GameplayConfig): boolean {
    return this.modeFor(category, config) === "unlock";
  }

  /** True when the item should be omitted from the Kyber budget (unlimited spawns). */
  isUnlimited(
    category: string,
    itemId: string,
    config: GameplayConfig,
    unlocked: ReadonlySet<string> | readonly string[],
    grantedQty: number,
  ): boolean {
    if (!this.isUnlock(category, config)) return false;
    const set = unlocked instanceof Set ? unlocked : new Set(unlocked);
    return set.has(itemId) || grantedQty > 0;
  }
}
