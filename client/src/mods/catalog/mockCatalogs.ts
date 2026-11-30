// Sample catalogs for ?mock=1 so the Mods page and the settings picker have content.
import type { LibraryMod, ServerModEntry } from "../types.js";
import type { ModCatalog } from "./ModCatalogStore.js";

const mb = (n: number) => n * 1024 * 1024;

const row = (name: string, version: string, size: number): ServerModEntry => ({ name, version, fileSize: mb(size) });

/** Two sample catalogs for the mods screens. */
export function mockCatalogs(): ModCatalog[] {
  const now = Date.now();
  return [
    {
      id: "mock-gameplay",
      name: "Gameplay overhaul",
      updatedAt: now,
      mods: [
        row("Rebalanced Heroes", "2.3.1", 18),
        row("Better AI", "3.1.0", 22),
        row("Weapon Tweaks", "0.9.2", 4),
        row("Hero Abilities+", "2.0.1", 31),
      ],
    },
    {
      id: "mock-maps",
      name: "Maps and starfighters",
      updatedAt: now,
      mods: [row("Custom Maps Pack", "1.2", 890), row("Starfighter Overhaul", "1.2.0", 420)],
    },
  ];
}

/** Sample installed mods for ?mock=1: most catalog mods plus a cosmetic; Starfighter Overhaul is left uninstalled. */
export function mockLibrary(): LibraryMod[] {
  const mod = (name: string, version: string, size: number, scope: LibraryMod["scope"] = "server"): LibraryMod => ({
    name,
    version,
    category: scope === "server" ? "Gameplay" : "Cosmetic",
    scope,
    fileSize: mb(size),
    path: `C:/fake/mods/${name}.fbmod`,
  });
  return [
    mod("Rebalanced Heroes", "2.3.1", 18),
    mod("Better AI", "3.1.0", 22),
    mod("Weapon Tweaks", "0.9.2", 4),
    mod("Hero Abilities+", "2.0.1", 31),
    mod("Custom Maps Pack", "1.2", 890),
    mod("HD Skins", "1.0", 64, "local"),
    // A pack (.fbcollection) and its parts, which the installed list folds under it.
    { ...mod("Galactic Overhaul", "4.0", 1 + overhaulParts.reduce((total, [, size]) => total + size, 0)), path: "C:/fake/mods/Galactic Overhaul.fbcollection", parts: overhaulParts.map(partPath) },
    ...overhaulParts.map(([name, size]) => mod(name, "4.0", size)),
  ];
}

// Mock pack part files: name and size in MB.
const overhaulParts: readonly (readonly [string, number])[] = [
  ["Overhaul Core", 120],
  ["Overhaul Heroes", 46],
  ["Overhaul Reinforcements", 38],
  ["Overhaul Skins", 210],
];

// Mock path of a pack part.
function partPath([name]: readonly [string, number]): string {
  return `C:/fake/mods/${name}.fbmod`;
}
