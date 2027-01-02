// Per faction matchup EraLock compatibility, and native-maps (IOI alone) compatibility, of one editor match.
import { ERA_MATCHUPS } from "@shared/galaxy/matchupControl.js";
import type { Era } from "@shared/galaxy/schema.js";
import { MapCatalog } from "@shared/galaxy/mapCatalog.js";
import { BundledEraLockCatalog } from "@shared/mods/bundledEraLocks.js";
import { IoiSupport } from "@shared/mods/ioiSupport.js";
import nativeWorlds from "@shared/mods/native-worlds.json" with { type: "json" };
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

/** The eras with their own worlds, each with its same-era matchup key. */
export const FALLBACK_ERAS: readonly { id: Era; matchupKey: string }[] = (["ot", "prequel", "sequel"] as const).map(
  (id, index) => ({ id, matchupKey: ERA_MATCHUPS[index]!.join("@") }),
);

/** Hero mode ids: they mix every era's heroes, so any era may play them (mirrors native_worlds.rs). */
const HERO_MODES = new Set(["HeroesVersusVillains", "Mode6", "Mode7"]);

// The era of a same-era matchup key; undefined for "any" and cross-era pairs.
export function eraOfMatchup(matchupKey: string): Era | undefined {
  const pair = matchupKey.split("@");
  return FALLBACK_ERAS.find((era) => era.matchupKey.split("@").every((faction) => pair.includes(faction)))?.id;
}

// True when a campaign of `era` plays the match as it is without cross-era battles: the era's own world, or heroes.
export function eraAllows(era: Era, map: string, gamemode: string): boolean {
  const resolved = MapCatalog.instance.resolve(map, gamemode);
  if (!resolved) return false;
  if (HERO_MODES.has(resolved.mode)) return true;
  return nativeWorlds.worlds.some((world) => world.era === era && world.maps.includes(resolved.mapName));
}
