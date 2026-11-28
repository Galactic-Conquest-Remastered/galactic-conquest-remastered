// Per faction matchup EraLock compatibility, and native-maps (IOI alone) compatibility, of one editor match.
import { MapCatalog } from "@shared/galaxy/mapCatalog.js";
import { BundledEraLockCatalog } from "@shared/mods/bundledEraLocks.js";
import { IoiSupport } from "@shared/mods/ioiSupport.js";
import { ShippedCatalog } from "../../app/ShippedCatalog.js";

export type MatchupCompatibility = {
  a: { id: string; name: string };
  b: { id: string; name: string };
  compatible: boolean;
};

// Lists each supported matchup (one per shipped EraLock) with whether its EraLock supports the match, in manifest (era) order.
export function matchCompatibility(map: string, gamemode: string): MatchupCompatibility[] {
  const resolved = MapCatalog.instance.resolve(map, gamemode);
  const eraLocks = BundledEraLockCatalog.instance;
  const shipped = ShippedCatalog.instance;
  return eraLocks.list().map((mod) => {
    const [aId, bId] = mod.factions;
    return {
      a: { id: aId, name: shipped.factionName(aId) },
      b: { id: bId, name: shipped.factionName(bId) },
      compatible: !resolved || eraLocks.isSupported(mod, resolved.map, resolved.mode),
    };
  });
}

// True when at least one faction matchup cannot play the match under its EraLock.
export function hasIncompatibleMatchup(rows: readonly MatchupCompatibility[]): boolean {
  return rows.some((row) => !row.compatible);
}

// True when a native-maps campaign (no EraLock, IOI alone) can play the match; an unknown match counts as playable.
export function nativeMapsCompatible(map: string, gamemode: string): boolean {
  const resolved = MapCatalog.instance.resolve(map, gamemode);
  return !resolved || IoiSupport.instance.isSupported(resolved.map, resolved.mode);
}
