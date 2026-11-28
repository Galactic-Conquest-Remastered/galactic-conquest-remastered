// Pure shop helper for tiered upgrade progression.
import type { TieredUpgradeView, UpgradeTierView } from "./types.js";

/** Next tier to buy, or null when maxed. */
export function nextTier(upgrade: TieredUpgradeView): UpgradeTierView | null {
  return upgrade.tiers[upgrade.ownedIndex + 1] ?? null;
}
