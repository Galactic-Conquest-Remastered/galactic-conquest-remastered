// Sample catalogs for ?mock=1 so the Mods page and the settings picker have content.
import { hasNexusIds, nexusModPage } from "./catalogEntries.js";
import type { LibraryMod, NexusModDetail, ServerModEntry } from "../types.js";
import type { ModCatalog } from "./ModCatalogStore.js";

const mb = (n: number) => n * 1024 * 1024;

const row = (name: string, version: string, size: number, modId: number, fileId: number): ServerModEntry => ({
  name,
  version,
  fileSize: mb(size),
  nexusModId: modId,
  nexusFileId: fileId,
});

/** Two sample catalogs for the mods screens. */
export function mockCatalogs(): ModCatalog[] {
  const now = Date.now();
  return [
    {
      id: "mock-gameplay",
      name: "Gameplay overhaul",
      updatedAt: now,
      mods: [
        row("Rebalanced Heroes", "2.3.1", 18, 201, 2010),
        row("Better AI", "3.1.0", 22, 202, 2020),
        row("Weapon Tweaks", "0.9.2", 4, 203, 2030),
        row("Hero Abilities+", "2.0.1", 31, 204, 2040),
      ],
    },
    {
      id: "mock-maps",
      name: "Maps and starfighters",
      updatedAt: now,
      mods: [
        row("Custom Maps Pack", "1.2", 890, 205, 2050),
        row("Starfighter Overhaul", "1.2.0", 420, 1234, 12340),
      ],
    },
  ];
}

/** Sample installed mods for ?mock=1: most catalog mods plus a cosmetic; Starfighter Overhaul is left uninstalled. */
export function mockLibrary(): LibraryMod[] {
  const mod = (
    name: string,
    version: string,
    size: number,
    modId: number | null,
    scope: LibraryMod["scope"] = "server",
  ): LibraryMod => ({
    name,
    version,
    category: scope === "server" ? "Gameplay" : "Cosmetic",
    scope,
    fileSize: mb(size),
    path: `C:/fake/mods/${name}.fbmod`,
    ...(modId ? { link: nexusModPage(modId) } : {}),
  });
  return [
    mod("Rebalanced Heroes", "2.3.1", 18, 201),
    mod("Better AI", "3.1.0", 22, 202),
    mod("Weapon Tweaks", "0.9.2", 4, 203),
    mod("Hero Abilities+", "2.0.1", 31, 204),
    mod("Custom Maps Pack", "1.2", 890, 205),
    mod("HD Skins", "1.0", 64, null, "local"),
    // A pack (.fbcollection) and its parts, which the installed list folds under it.
    { ...mod("Galactic Overhaul", "4.0", 1 + overhaulParts.reduce((total, [, size]) => total + size, 0), null), path: "C:/fake/mods/Galactic Overhaul.fbcollection", parts: overhaulParts.map(partPath) },
    ...overhaulParts.map(([name, size]) => mod(name, "4.0", size, null)),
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

/** Fills FakeNexus.details so mock make-catalog / sanitizer can resolve library headers. */
export function seedMockNexusDetails(details: Map<number, NexusModDetail>): void {
  for (const catalog of mockCatalogs()) {
    for (const mod of catalog.mods) {
      if (!hasNexusIds(mod)) continue;
      details.set(mod.nexusModId, {
        modId: mod.nexusModId,
        name: mod.name,
        author: "mock",
        summary: "",
        endorsements: 0,
        downloads: 0,
        category: "Gameplay",
        likelyServerSide: true,
        version: mod.version,
        updatedAt: "",
        description: "",
        files: [
          {
            fileId: mod.nexusFileId,
            name: "main",
            version: mod.version,
            kind: "main",
            sizeBytes: mod.fileSize ?? 1,
            description: "",
          },
        ],
      });
    }
  }
}
