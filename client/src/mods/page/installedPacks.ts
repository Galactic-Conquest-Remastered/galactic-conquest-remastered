// Groups installed mods the way Kyber does: a pack (.fbcollection) is one row and its part files hide under it.
import type { LibraryMod } from "../types.js";

// Path key that ignores case and slash direction (Windows file names, manifest spelling).
function pathKey(path: string): string {
  return path.replace(/\//g, "\\").toLowerCase();
}

// Keys of every file some pack in `mods` lists as a part.
function packedKeys(mods: readonly LibraryMod[]): Set<string> {
  return new Set(mods.flatMap((mod) => mod.parts ?? []).map(pathKey));
}

/** The rows the installed list shows: packs and single mods, without any pack's parts. */
export function topLevelMods(mods: readonly LibraryMod[]): LibraryMod[] {
  const packed = packedKeys(mods);
  return mods.filter((mod) => !packed.has(pathKey(mod.path)));
}

/** A pack's installed parts in manifest order; empty for a single mod. */
export function packParts(pack: LibraryMod, mods: readonly LibraryMod[]): LibraryMod[] {
  const byKey = new Map(mods.map((mod) => [pathKey(mod.path), mod] as const));
  return (pack.parts ?? []).flatMap((part) => byKey.get(pathKey(part)) ?? []);
}

/** Files to delete for the chosen rows: each chosen pack takes along the parts no remaining pack still lists. */
export function deletionPaths(chosen: readonly string[], mods: readonly LibraryMod[]): string[] {
  const chosenKeys = new Set(chosen.map(pathKey));
  const kept = packedKeys(mods.filter((mod) => !chosenKeys.has(pathKey(mod.path))));
  const parts = mods
    .filter((mod) => chosenKeys.has(pathKey(mod.path)))
    .flatMap((pack) => packParts(pack, mods))
    .map((part) => part.path)
    .filter((path) => !kept.has(pathKey(path)) && !chosenKeys.has(pathKey(path)));
  return [...chosen, ...new Set(parts)];
}
