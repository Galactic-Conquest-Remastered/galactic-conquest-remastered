// Offline fixture data for the Nexus browser dev preview.
import type {
  NexusCategory,
  NexusModDetail,
  NexusModSummary,
  NexusSearchPage,
} from "../types.js";

export const MOCK_NEXUS_CATEGORIES: NexusCategory[] = [
  { id: 0, name: "All", likelyServerSide: false },
  { id: 1, name: "Gameplay", likelyServerSide: true },
  { id: 2, name: "Maps", likelyServerSide: true },
  { id: 3, name: "Visual", likelyServerSide: false },
  { id: 4, name: "Audio", likelyServerSide: false },
];

const TILE_A: NexusModSummary = {
  modId: 101,
  name: "Galactic Conquest Plus",
  author: "NexuModder",
  summary: "Expanded GC rules, fleet caps, and UI tweaks for long campaigns.",
  pictureUrl: undefined,
  endorsements: 842,
  downloads: 12400,
  category: "Gameplay",
  likelyServerSide: true,
  version: "2.4.1",
  updatedAt: "2026-03-01T12:00:00Z",
};

const TILE_B: NexusModSummary = {
  modId: 102,
  name: "Hoth Surface Overhaul",
  author: "IceForge",
  summary: "Higher-detail Hoth terrain and lighting for ground assault.",
  pictureUrl: undefined,
  endorsements: 312,
  downloads: 5100,
  category: "Maps",
  likelyServerSide: true,
  version: "1.0.3",
  updatedAt: "2026-02-14T08:30:00Z",
};

const TILE_C: NexusModSummary = {
  modId: 103,
  name: "Imperial UI Pack",
  author: "VaderDesign",
  summary: "Local HUD reskin. Does not affect match sync.",
  pictureUrl: undefined,
  endorsements: 96,
  downloads: 2200,
  category: "Visual",
  likelyServerSide: false,
  version: "0.9.0",
  updatedAt: "2026-01-20T16:00:00Z",
};

const TILE_D: NexusModSummary = {
  modId: 104,
  name: "Clone Wars Era Units",
  author: "501stStudio",
  summary: "Adds era-accurate trooper variants and hero loadouts.",
  pictureUrl: undefined,
  endorsements: 1205,
  downloads: 28900,
  category: "Gameplay",
  likelyServerSide: true,
  version: "3.1.0",
  updatedAt: "2026-03-10T09:00:00Z",
};

const BASE_TILES = [TILE_A, TILE_B, TILE_C, TILE_D];

export const MOCK_NEXUS_PAGE: NexusSearchPage = {
  total: 483,
  mods: Array.from({ length: 20 }, (_, i) => {
    const base = BASE_TILES[i % BASE_TILES.length]!;
    return i < BASE_TILES.length ? base : { ...base, modId: base.modId + i * 10, name: `${base.name} ${i}` };
  }),
};

export const MOCK_NEXUS_DETAIL: NexusModDetail = {
  ...TILE_A,
  description:
    "Galactic Conquest Plus extends the stock GC loop with configurable fleet caps, " +
    "treasury rules, and battle reward tuning. Host and joiners must run the same version.",
  files: [
    {
      fileId: 1001,
      name: "GCPlus-main.fbmod",
      version: "2.4.1",
      kind: "main",
      sizeBytes: 48_500_000,
      description: "Primary mod package. Required for multiplayer.",
    },
    {
      fileId: 1002,
      name: "GCPlus-optional-maps.fbmod",
      version: "2.4.1",
      kind: "optional",
      sizeBytes: 12_300_000,
      description: "Extra planet art packs. Optional for hosts.",
    },
    {
      fileId: 1003,
      name: "GCPlus-readme.txt",
      version: "2.4.1",
      kind: "misc",
      sizeBytes: 4_200,
      description: "Install notes and changelog.",
    },
  ],
};
