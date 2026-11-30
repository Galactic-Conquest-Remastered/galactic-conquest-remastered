// Collection rows from installed mods: name, version, scope and size, as the mod files name them.
import type { CatalogMod, LibraryMod } from "../types.js";

/** True when this PC's copy of a mod is cosmetic (local scope); those never sync. */
export type IsCosmeticMod = (mod: { name: string; version: string }) => boolean;

/** Cosmetic check against the installed library; nothing is cosmetic before the first scan. */
export function cosmeticCheck(installed: readonly LibraryMod[] | null): IsCosmeticMod {
  if (!installed) return () => false;
  const local = new Set(installed.filter((lib) => lib.scope === "local").map((lib) => `${lib.name}\0${lib.version}`));
  return (mod) => local.has(`${mod.name}\0${mod.version}`);
}

/** Collection rows for installed mods: server and client-side (cosmetic) mods alike. */
export function entriesFromLibrary(mods: readonly LibraryMod[]): CatalogMod[] {
  return mods.map((mod) => ({ name: mod.name, version: mod.version, scope: mod.scope, fileSize: mod.fileSize }));
}
