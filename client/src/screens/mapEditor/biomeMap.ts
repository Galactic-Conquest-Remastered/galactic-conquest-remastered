// Planet look metadata, biome-to-Battlefront-II map affinity, mode categories (excluding CO-OP, Ewok Hunt and Supremacy Ground/Space), and battle ranking.
import { MapCatalog } from "@shared/galaxy/mapCatalog.js";
import type { PlanetLook } from "@shared/galaxy/schema.js";

export type PlanetLookInfo = {
  id: PlanetLook;
  label: string;
  subtitle: string;
  swatch: string;
  rim: string;
};

export const PLANET_LOOKS: readonly PlanetLookInfo[] = [
  { id: "ocean", label: "Water world", subtitle: "Ocean & islands", swatch: "#1a6898", rim: "#5ec8e8" },
  { id: "desert", label: "Desert", subtitle: "Dunes & canyons", swatch: "#a87838", rim: "#d8b878" },
  { id: "ice", label: "Ice", subtitle: "Glacial plains", swatch: "#8eb8d8", rim: "#e8f4ff" },
  { id: "forest", label: "Forest", subtitle: "Temperate woods", swatch: "#2d7a42", rim: "#6ec87a" },
  { id: "jungle", label: "Jungle", subtitle: "Dense canopy", swatch: "#286820", rim: "#58a848" },
  { id: "lava", label: "Volcanic", subtitle: "Magma & ash", swatch: "#c62810", rim: "#ff8844" },
  { id: "city", label: "City", subtitle: "Ecumenopolis", swatch: "#a67c32", rim: "#e8c070" },
  { id: "gas", label: "Gas giant", subtitle: "Banded storms", swatch: "#b88a58", rim: "#e8c088" },
  { id: "rock", label: "Rocky", subtitle: "Barren & salt flats", swatch: "#686058", rim: "#a8a098" },
];

// Modes excluded everywhere in the Map Editor per design specification.
export const EXCLUDED_EDITOR_MODES: ReadonlySet<string> = new Set([
  "CO-OP Attack",
  "CO-OP Defend",
  "Ewok Hunt",
  "Supremacy Ground",
  "Supremacy Space",
]);

// Ordered Battlefront II map preferences per planet type so matching battles show first.
const LOOK_MAP_PREFERENCES: Readonly<Record<PlanetLook, readonly string[]>> = {
  ocean: ["Kamino", "Scarif", "Republic Venator", "Bespin", "Fondor"],
  desert: [
    "Tatooine",
    "Tatooine - Mos Eisley",
    "Tatooine - Jabba's Palace",
    "Jabba's Palace",
    "Geonosis",
    "Jakku",
    "Crait",
  ],
  ice: ["Hoth", "Starkiller Base", "Crait"],
  forest: [
    "Endor",
    "Endor - Ewok Village",
    "Endor - Research Station 9",
    "Takodana",
    "Yavin 4",
    "D'Qar",
  ],
  jungle: ["Felucia", "Kashyyyk", "Yavin 4", "Ajan Kloss", "Takodana"],
  lava: ["Kessel", "Death Star II", "Geonosis", "Separatist Dreadnought", "Starkiller Base"],
  city: ["Naboo", "Naboo - Theed Palace", "Naboo - Palace Hangar", "Bespin", "Death Star II"],
  gas: ["Bespin", "Fondor", "Ryloth", "Kamino", "Unknown Regions", "D'Qar"],
  rock: ["Geonosis", "Kessel", "Crait", "Fondor", "Ryloth"],
};

// Allowed Battlefront II modes ordered ahead of skirmish modes inside each map tier (excludes CO-OP, Ewok Hunt and Supremacy Ground/Space).
export const MODE_PRIORITY: readonly string[] = [
  "Galactic Assault",
  "Supremacy",
  "Starfighter Assault",
  "Blast",
  "Strike",
  "Extraction",
  "Heroes Versus Villains",
  "Hero Showdown",
  "Hero Starfighters",
  "Jetpack Cargo",
];

export type BattleModeCategoryId =
  | "all"
  | "supremacy"
  | "assault"
  | "heroes"
  | "operations"
  | "extra";

export type BattleModeCategory = {
  id: BattleModeCategoryId;
  label: string;
  modes: readonly string[];
};

// Base Battlefront II mode categories used by the filter-based match picker (CO-OP, Ewok Hunt and Supremacy Ground/Space excluded).
export const BATTLE_MODE_CATEGORIES: readonly BattleModeCategory[] = [
  { id: "all", label: "All", modes: MODE_PRIORITY },
  {
    id: "supremacy",
    label: "Supremacy",
    modes: ["Supremacy"],
  },
  {
    id: "assault",
    label: "Assault",
    modes: ["Galactic Assault", "Starfighter Assault"],
  },
  {
    id: "heroes",
    label: "Heroes & Villains",
    modes: ["Heroes Versus Villains", "Hero Showdown", "Hero Starfighters"],
  },
  {
    id: "operations",
    label: "Operations",
    modes: ["Blast", "Strike", "Extraction"],
  },
  {
    id: "extra",
    label: "Extra",
    modes: ["Jetpack Cargo"],
  },
];

export type RankedMapOption = {
  map: string;
  recommended: boolean;
  supportedModes: ReadonlySet<string>;
};

export type RankedBattleOption = {
  map: string;
  gamemode: string;
  recommended: boolean;
  reason?: string;
};

// Returns metadata for a PlanetLook id.
export function lookInfo(look: PlanetLook): PlanetLookInfo {
  return PLANET_LOOKS.find((entry) => entry.id === look) ?? PLANET_LOOKS[0]!;
}

// Lists distinct Battlefront II maps ordered by biome affinity first, with each map's supported non-excluded modes.
export function listRankedMapsForLook(look: PlanetLook): RankedMapOption[] {
  const catalog = MapCatalog.instance;
  const preferred = LOOK_MAP_PREFERENCES[look];
  const prefRank = new Map<string, number>();
  preferred.forEach((name, idx) => prefRank.set(name.toLowerCase(), idx));

  const SKIP_DUPLICATES = new Set(["jabba's palace", "first order star destroyer"]);
  const allowedModes = catalog.listGamemodes().filter((m) => !EXCLUDED_EDITOR_MODES.has(m));
  const mapNames = new Set<string>();
  for (const mode of allowedModes) {
    for (const mapName of catalog.mapsForGamemode(mode)) {
      if (!SKIP_DUPLICATES.has(mapName.toLowerCase())) {
        mapNames.add(mapName);
      }
    }
  }

  return [...mapNames]
    .map((map) => {
      const supportedModes = new Set<string>();
      for (const mode of allowedModes) {
        if (catalog.resolve(map, mode)) {
          supportedModes.add(mode);
        }
      }
      const rank = prefRank.get(map.toLowerCase());
      return {
        map,
        recommended: rank !== undefined,
        rank: rank ?? 999,
        supportedModes,
      };
    })
    .filter((entry) => entry.supportedModes.size > 0)
    .sort((a, b) => {
      if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
      if (a.rank !== b.rank) return a.rank - b.rank;
      return a.map.localeCompare(b.map);
    })
    .map(({ map, recommended, supportedModes }) => ({ map, recommended, supportedModes }));
}

// Lists valid Battlefront II (map, gamemode) pairs (excluding CO-OP, Ewok Hunt and Supremacy Ground/Space), showcasing best matches for the planet type first.
export function listRankedBattlePairs(
  look: PlanetLook,
  query = "",
): RankedBattleOption[] {
  const catalog = MapCatalog.instance;
  const lookLabel = lookInfo(look).label;
  const preferredMaps = LOOK_MAP_PREFERENCES[look];
  const mapRank = new Map<string, number>();
  preferredMaps.forEach((name, idx) => mapRank.set(name.toLowerCase(), idx));

  const modeRank = new Map<string, number>();
  MODE_PRIORITY.forEach((name, idx) => modeRank.set(name.toLowerCase(), idx));

  const pairs: {
    map: string;
    gamemode: string;
    recommended: boolean;
    reason?: string;
    mRank: number;
    modeScore: number;
  }[] = [];
  const seen = new Set<string>();

  for (const modeName of catalog.listGamemodes()) {
    if (EXCLUDED_EDITOR_MODES.has(modeName)) continue;
    const modeScore = modeRank.get(modeName.toLowerCase()) ?? 99;
    for (const mapName of catalog.mapsForGamemode(modeName)) {
      const key = `${mapName.toLowerCase()}::${modeName.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const mRank = mapRank.get(mapName.toLowerCase());
      const recommended = mRank !== undefined;
      pairs.push({
        map: mapName,
        gamemode: modeName,
        recommended,
        reason: recommended ? `Matches ${lookLabel.toLowerCase()}` : undefined,
        mRank: mRank ?? 999,
        modeScore,
      });
    }
  }

  pairs.sort((a, b) => {
    if (a.recommended !== b.recommended) return a.recommended ? -1 : 1;
    if (a.mRank !== b.mRank) return a.mRank - b.mRank;
    if (a.modeScore !== b.modeScore) return a.modeScore - b.modeScore;
    const byMap = a.map.localeCompare(b.map);
    return byMap !== 0 ? byMap : a.gamemode.localeCompare(b.gamemode);
  });

  const q = query.trim().toLowerCase();
  const filtered = q
    ? pairs.filter(
        (p) =>
          p.map.toLowerCase().includes(q) ||
          p.gamemode.toLowerCase().includes(q) ||
          (p.reason?.toLowerCase().includes(q) ?? false),
      )
    : pairs;

  return filtered.map(({ map, gamemode, recommended, reason }) => ({
    map,
    gamemode,
    recommended,
    reason,
  }));
}
