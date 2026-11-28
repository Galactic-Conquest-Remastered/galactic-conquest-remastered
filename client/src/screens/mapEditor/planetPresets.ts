// Curated Star Wars planet presets with canonical biomes and BF2 battle pairs.
import { MapCatalog } from "@shared/galaxy/mapCatalog.js";
import type { PlanetLook } from "@shared/galaxy/schema.js";
import { EXCLUDED_EDITOR_MODES, MODE_PRIORITY } from "./biomeMap.js";

export type PlanetPreset = {
  id: string;
  name: string;
  region: string;
  capturable: boolean;
  look: PlanetLook;
  radius: number;
  blurb: string;
  defaultBattle?: { map: string; gamemode: string };
  /** When set, instantiates a uniform distribution across all non-excluded modes on this BF2 map. */
  battleMap?: string;
  hero?: string;
};

// Distributes 100 percentage points uniformly as positive integers across `count` slots.
export function uniformIntegerWeights(count: number): number[] {
  if (count <= 0) return [];
  const base = Math.floor(100 / count);
  const rem = 100 - base * count;
  return Array.from({ length: count }, (_, idx) => (idx < rem ? base + 1 : base));
}

// Distributes probability `1.00` uniformly as 2-decimal probabilities summing cleanly to `1`.
export function uniformProbabilities(count: number): number[] {
  return uniformIntegerWeights(count).map((w) => w / 100);
}

// Hero and starfighter modes never take part in a planet's battle rotation.
const HERO_OR_STARFIGHTER_MODES: ReadonlySet<string> = new Set([
  "Starfighter Assault",
  "Heroes Versus Villains",
  "Hero Showdown",
  "Hero Starfighters",
]);

// Builds a uniform distribution over the ground modes a BF2 map supports (no heroes, no starfighters, no CO-OP).
export function uniformBattleOptionsForBf2Map(
  mapName: string,
): { map: string; gamemode: string; weight: number }[] {
  const catalog = MapCatalog.instance;
  const pairs: { map: string; gamemode: string }[] = [];
  const seen = new Set<string>();
  for (const mode of MODE_PRIORITY) {
    if (EXCLUDED_EDITOR_MODES.has(mode) || HERO_OR_STARFIGHTER_MODES.has(mode)) continue;
    const resolved = catalog.resolve(mapName, mode);
    if (!resolved) continue;
    const key = `${resolved.map}\0${resolved.mode}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({ map: resolved.mapName, gamemode: resolved.modeName });
  }
  const probs = uniformProbabilities(pairs.length);
  return pairs.map((pair, idx) => ({
    map: pair.map,
    gamemode: pair.gamemode,
    weight: probs[idx] ?? 1,
  }));
}

// Page 1 of Add World: generic planet types.
export const PLANET_TYPE_PRESETS: readonly PlanetPreset[] = [
  {
    id: "water-world",
    name: "Water world",
    region: "Ocean & islands",
    capturable: true,
    look: "ocean",
    radius: 0.6,
    blurb: "Deep ocean world with scattered island archipelagos.",
    defaultBattle: { map: "Kamino", gamemode: "Galactic Assault" },
  },
  {
    id: "desert-world",
    name: "Desert world",
    region: "Dunes & canyons",
    capturable: true,
    look: "desert",
    radius: 0.6,
    blurb: "Arid desert world of dunes, canyons, and dry mesas.",
    defaultBattle: { map: "Tatooine", gamemode: "Galactic Assault" },
  },
  {
    id: "ice-world",
    name: "Ice world",
    region: "Glacial plains",
    capturable: true,
    look: "ice",
    radius: 0.6,
    blurb: "Frozen world of snowfields, glaciers, and ice caverns.",
    defaultBattle: { map: "Hoth", gamemode: "Galactic Assault" },
  },
  {
    id: "forest-world",
    name: "Forest world",
    region: "Temperate woods",
    capturable: true,
    look: "forest",
    radius: 0.6,
    blurb: "Temperate continental world of forests, rivers, and plains.",
    defaultBattle: { map: "Endor", gamemode: "Galactic Assault" },
  },
  {
    id: "jungle-world",
    name: "Jungle world",
    region: "Dense canopy",
    capturable: true,
    look: "jungle",
    radius: 0.6,
    blurb: "Lush tropical world covered in dense jungle canopy.",
    defaultBattle: { map: "Yavin 4", gamemode: "Galactic Assault" },
  },
  {
    id: "volcanic-world",
    name: "Volcanic world",
    region: "Magma & ash",
    capturable: true,
    look: "lava",
    radius: 0.6,
    blurb: "Tectonically active world scarred by lava rivers and ash.",
    defaultBattle: { map: "Kessel", gamemode: "Blast" },
  },
  {
    id: "city-world",
    name: "City world",
    region: "Ecumenopolis",
    capturable: true,
    look: "city",
    radius: 0.65,
    blurb: "Urbanized metropolitan world of towering skylines.",
    defaultBattle: { map: "Naboo", gamemode: "Galactic Assault" },
  },
  {
    id: "gas-giant",
    name: "Gas giant",
    region: "Banded storms",
    capturable: true,
    look: "gas",
    radius: 0.75,
    blurb: "Massive banded gas giant with upper-atmosphere platforms.",
    defaultBattle: { map: "Bespin", gamemode: "Blast" },
  },
  {
    id: "rocky-world",
    name: "Rocky world",
    region: "Barren & salt flats",
    capturable: true,
    look: "rock",
    radius: 0.55,
    blurb: "Barren rocky world of craters, cliffs, and mineral flats.",
    defaultBattle: { map: "Crait", gamemode: "Galactic Assault" },
  },
  {
    id: "waypoint",
    name: "Waypoint",
    region: "Hyperlane junction",
    capturable: false,
    look: "rock",
    radius: 0.5,
    blurb: "Hyperlane waypoint. Cannot be owned.",
  },
];

// Page 2 of Add World: playable Battlefront II planets/locations with uniform mode distributions.
export const BF2_PLANET_PRESETS: readonly PlanetPreset[] = [
  {
    id: "kamino",
    name: "Kamino",
    region: "Water world",
    capturable: true,
    look: "ocean",
    radius: 0.6,
    blurb: "Storm-swept ocean world housing the clone facilities.",
    defaultBattle: { map: "Kamino", gamemode: "Galactic Assault" },
    battleMap: "Kamino",
  },
  {
    id: "scarif",
    name: "Scarif",
    region: "Water world",
    capturable: true,
    look: "ocean",
    radius: 0.6,
    blurb: "Tropical island archipelago with a hidden citadel vault.",
    defaultBattle: { map: "Scarif", gamemode: "Supremacy" },
    battleMap: "Scarif",
  },
  {
    id: "tatooine",
    name: "Tatooine",
    region: "Desert",
    capturable: true,
    look: "desert",
    radius: 0.7,
    blurb: "Twin-sun desert world dominated by Hutt cartels and moisture farms.",
    defaultBattle: { map: "Tatooine", gamemode: "Galactic Assault" },
    battleMap: "Tatooine",
    hero: "Luke Skywalker",
  },
  {
    id: "geonosis",
    name: "Geonosis",
    region: "Desert",
    capturable: true,
    look: "desert",
    radius: 0.6,
    blurb: "Red desert spires hiding subterranean Separatist droid foundries.",
    defaultBattle: { map: "Geonosis", gamemode: "Galactic Assault" },
    battleMap: "Geonosis",
  },
  {
    id: "jakku",
    name: "Jakku",
    region: "Desert",
    capturable: true,
    look: "desert",
    radius: 0.6,
    blurb: "Scorching desert graveyard littered with fallen capital ships.",
    defaultBattle: { map: "Jakku", gamemode: "Galactic Assault" },
    battleMap: "Jakku",
  },
  {
    id: "ryloth",
    name: "Ryloth",
    region: "Desert",
    capturable: true,
    look: "desert",
    radius: 0.55,
    blurb: "Mesas, canyon trenches, and Twi'lek resistance strongholds.",
    defaultBattle: { map: "Ryloth", gamemode: "Starfighter Assault" },
    battleMap: "Ryloth",
  },
  {
    id: "hoth",
    name: "Hoth",
    region: "Ice",
    capturable: true,
    look: "ice",
    radius: 0.55,
    blurb: "Frozen Outer Rim wasteland shielding hidden Echo Base.",
    defaultBattle: { map: "Hoth", gamemode: "Galactic Assault" },
    battleMap: "Hoth",
  },
  {
    id: "starkiller-base",
    name: "Starkiller Base",
    region: "Ice",
    capturable: true,
    look: "ice",
    radius: 0.6,
    blurb: "Crystal-bearing ice world converted into a First Order superweapon.",
    defaultBattle: { map: "Starkiller Base", gamemode: "Galactic Assault" },
    battleMap: "Starkiller Base",
  },
  {
    id: "naboo",
    name: "Naboo",
    region: "Forest",
    capturable: true,
    look: "forest",
    radius: 0.6,
    blurb: "Green plains, waterfalls, and the classical palace city of Theed.",
    defaultBattle: { map: "Naboo", gamemode: "Galactic Assault" },
    battleMap: "Naboo",
  },
  {
    id: "endor",
    name: "Endor",
    region: "Forest",
    capturable: true,
    look: "forest",
    radius: 0.55,
    blurb: "Towering redwood forest moon inhabited by Ewok tribes.",
    defaultBattle: { map: "Endor", gamemode: "Galactic Assault" },
    battleMap: "Endor",
  },
  {
    id: "takodana",
    name: "Takodana",
    region: "Forest",
    capturable: true,
    look: "forest",
    radius: 0.55,
    blurb: "Lush forested lakeshore world home to Maz Kanata's castle.",
    defaultBattle: { map: "Takodana", gamemode: "Galactic Assault" },
    battleMap: "Takodana",
  },
  {
    id: "d-qar",
    name: "D'Qar",
    region: "Forest",
    capturable: true,
    look: "forest",
    radius: 0.55,
    blurb: "Verdant Resistance base world encircled by orbital defense fleets.",
    defaultBattle: { map: "D'Qar", gamemode: "Starfighter Assault" },
    battleMap: "D'Qar",
  },
  {
    id: "yavin4",
    name: "Yavin 4",
    region: "Jungle",
    capturable: true,
    look: "jungle",
    radius: 0.65,
    blurb: "Jungle moon hiding Massassi temples and old hangars.",
    defaultBattle: { map: "Yavin 4", gamemode: "Galactic Assault" },
    battleMap: "Yavin 4",
  },
  {
    id: "kashyyyk",
    name: "Kashyyyk",
    region: "Jungle",
    capturable: true,
    look: "jungle",
    radius: 0.6,
    blurb: "Wookiee homeworld of mile-high wroshyr trees and coastal lagoons.",
    defaultBattle: { map: "Kashyyyk", gamemode: "Galactic Assault" },
    battleMap: "Kashyyyk",
  },
  {
    id: "felucia",
    name: "Felucia",
    region: "Jungle",
    capturable: true,
    look: "jungle",
    radius: 0.6,
    blurb: "Vibrant fungal jungle teeming with bioluminescent flora.",
    defaultBattle: { map: "Felucia", gamemode: "Supremacy" },
    battleMap: "Felucia",
  },
  {
    id: "ajan-kloss",
    name: "Ajan Kloss",
    region: "Jungle",
    capturable: true,
    look: "jungle",
    radius: 0.55,
    blurb: "Dense jungle moon serving as a clandestine Resistance encampment.",
    defaultBattle: { map: "Ajan Kloss", gamemode: "Supremacy" },
    battleMap: "Ajan Kloss",
  },
  {
    id: "bespin",
    name: "Bespin",
    region: "Gas giant",
    capturable: true,
    look: "gas",
    radius: 0.75,
    blurb: "Tibanna gas giant suspending floating Cloud City.",
    defaultBattle: { map: "Bespin", gamemode: "Blast" },
    battleMap: "Bespin",
  },
  {
    id: "crait",
    name: "Crait",
    region: "Rocky",
    capturable: true,
    look: "rock",
    radius: 0.6,
    blurb: "Mineral salt crust hiding an abandoned fortress.",
    defaultBattle: { map: "Crait", gamemode: "Galactic Assault" },
    battleMap: "Crait",
  },
  {
    id: "kessel",
    name: "Kessel",
    region: "Rocky",
    capturable: true,
    look: "rock",
    radius: 0.55,
    blurb: "Craggy spice-mining world locked inside the Akkadese Maelstrom.",
    defaultBattle: { map: "Kessel", gamemode: "Extraction" },
    battleMap: "Kessel",
  },
  {
    id: "unknown-regions",
    name: "Unknown Regions",
    region: "Rocky",
    capturable: true,
    look: "rock",
    radius: 0.55,
    blurb: "Uncharted deep-space sector contested by capital warships.",
    defaultBattle: { map: "Unknown Regions", gamemode: "Starfighter Assault" },
    battleMap: "Unknown Regions",
  },
  {
    id: "death-star-ii",
    name: "Death Star II",
    region: "City",
    capturable: true,
    look: "city",
    radius: 0.5,
    blurb: "Superweapon battle station armed with an axial superlaser.",
    defaultBattle: { map: "Death Star II", gamemode: "Galactic Assault" },
    battleMap: "Death Star II",
  },
  {
    id: "fondor",
    name: "Fondor",
    region: "Gas giant",
    capturable: true,
    look: "gas",
    radius: 0.55,
    blurb: "Orbital shipyard array above Fondor.",
    defaultBattle: { map: "Fondor", gamemode: "Starfighter Assault" },
    battleMap: "Fondor",
  },
];

export const STAR_WARS_PLANET_PRESETS: readonly PlanetPreset[] = [
  ...PLANET_TYPE_PRESETS,
  ...BF2_PLANET_PRESETS,
];
