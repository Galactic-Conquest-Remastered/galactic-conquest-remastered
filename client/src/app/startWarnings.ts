// The prompts a campaign start has to clear, decided from the lobby draft.
import { hasBattlefrontPlus, hasRecommendedGameplayMod } from "../mods/catalog/ModCatalogStore.js";
import { checkIoi } from "../mods/catalog/supportedIoi.js";
import type { ModIdentity } from "../mods/types.js";

/** One prompt shown before a campaign starts; only `expanded-maps-ioi` cannot be confirmed past. */
export type StartWarning =
  | { kind: "expanded-maps-ioi" }
  | { kind: "no-gameplay-mod" }
  | { kind: "ioi-version"; foundVersion: string }
  | { kind: "shop-bf-plus" };

/** The draft fields the prompts depend on. */
export type StartDraft = {
  mods: readonly ModIdentity[];
  expandedMaps: boolean;
  shopEnabled: boolean;
};

/** Prompts in the order to show them; empty when the campaign can start at once. */
export function startWarnings({ mods, expandedMaps, shopEnabled }: StartDraft): StartWarning[] {
  const ioi = checkIoi(mods);
  if (expandedMaps && ioi.kind !== "supported") return [{ kind: "expanded-maps-ioi" }];
  const warnings: StartWarning[] = [];
  if (!hasRecommendedGameplayMod(mods)) warnings.push({ kind: "no-gameplay-mod" });
  else if (ioi.kind === "other") warnings.push({ kind: "ioi-version", foundVersion: ioi.found.version });
  if (shopEnabled && hasBattlefrontPlus(mods)) warnings.push({ kind: "shop-bf-plus" });
  return warnings;
}
