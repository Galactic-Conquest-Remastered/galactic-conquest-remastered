// Canonical plain-English map and gamemode catalog mapped to Kyber Frostbite ids.
// Derived from third_party/Kyber/Launcher/lib/features/kyber/models/{maps,modes}.dart.

export type ResolvedBattlePair = {
  /** Kyber / Frostbite level path (e.g. "Levels/MP/DeathStar02_01/DeathStar02_01"). */
  map: string;
  /** Kyber mode id (e.g. "PlanetaryBattles"). */
  mode: string;
  /** Canonical plain-English map display name. */
  mapName: string;
  /** Canonical plain-English gamemode display name. */
  modeName: string;
};

type ModeSpec = {
  mode: string;
  name: string;
  aliases?: readonly string[];
  maps: readonly string[];
  /** Mode-specific plain-English names matching Kyber Launcher mapOverrides. */
  overrides?: Readonly<Record<string, string>>;
  /** True for CO-OP modes: playable only in singleplayer campaigns, never rolled in multiplayer. */
  singlePlayerOnly?: boolean;
};

/** Global Frostbite level path -> canonical plain-English map name (from Kyber maps.dart). */
const LEVEL_NAMES: Readonly<Record<string, string>> = {
  "S5_1/Levels/MP/Geonosis_01/Geonosis_01": "Geonosis",
  "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02": "Geonosis",
  "Levels/MP/Kamino_01/Kamino_01": "Kamino",
  "S7_1/Levels/Kamino_03/Kamino_03": "Kamino",
  "Levels/MP/Naboo_01/Naboo_01": "Naboo",
  "Levels/MP/Naboo_02/Naboo_02": "Naboo",
  "S7_2/Levels/Naboo_03/Naboo_03": "Naboo",
  "Levels/MP/Kashyyyk_01/Kashyyyk_01": "Kashyyyk",
  "S7/Levels/Kashyyyk_02/Kashyyyk_02": "Kashyyyk",
  "S8/Felucia/Levels/MP/Felucia_01/Felucia_01": "Felucia",
  "S3/Levels/Kessel_01/Kessel_01": "Kessel",
  "S9_3/Scarif/Levels/MP/Scarif_02/Scarif_02": "Scarif",
  "Levels/MP/Tatooine_01/Tatooine_01": "Tatooine",
  "S9_3/Tatooine_02/Tatooine_02": "Tatooine",
  "Levels/MP/Yavin_01/Yavin_01": "Yavin 4",
  "Levels/MP/Hoth_01/Hoth_01": "Hoth",
  "S9_3/Hoth_02/Hoth_02": "Hoth",
  "S2/Levels/CloudCity_01/CloudCity_01": "Bespin",
  "S2_2/Levels/JabbasPalace_01/JabbasPalace_01": "Jabba's Palace",
  "Levels/MP/Endor_01/Endor_01": "Endor",
  "S2_1/Levels/Endor_02/Endor_02": "Endor - Ewok Village",
  "S8_1/Endor_04/Endor_04": "Endor - Research Station 9",
  "Levels/MP/DeathStar02_01/DeathStar02_01": "Death Star II",
  "Levels/MP/Jakku_01/Jakku_01": "Jakku",
  "S9/Jakku_02/Jakku_02": "Jakku",
  "Levels/MP/Takodana_01/Takodana_01": "Takodana",
  "S9/Takodana_02/Takodana_02": "Takodana",
  "Levels/MP/StarKiller_01/StarKiller_01": "Starkiller Base",
  "S9/StarKiller_02/StarKiller_02": "Starkiller Base",
  "S1/Levels/Crait_01/Crait_01": "Crait",
  "S9_3/Crait/Crait_02": "Crait",
  "S9/Paintball/Levels/MP/Paintball_01/Paintball_01": "Ajan Kloss",
  "S9_3/COOP_NT_MC85/COOP_NT_MC85": "MC85 Star Cruiser",
  "S9_3/COOP_NT_FOSD/COOP_NT_FOSD": "First Order Star Destroyer",
  "Levels/Space/SB_DroidBattleShip_01/SB_DroidBattleShip_01": "Ryloth",
  "Levels/Space/SB_Kamino_01/SB_Kamino_01": "Kamino",
  "Levels/Space/SB_Fondor_01/SB_Fondor_01": "Fondor",
  "Levels/Space/SB_Endor_01/SB_Endor_01": "Endor",
  "Levels/Space/SB_Resurgent_01/SB_Resurgent_01": "Unknown Regions",
  "S1/Levels/Space/SB_SpaceBear_01/SB_SpaceBear_01": "D'Qar",
  // Legacy / non-rotation level present in eralock-coverage notes.
  "S9/Crait_CS/Crait_CS": "Crait",
};

/** Friendly map aliases -> canonical names searched after exact mode match. */
const MAP_ALIASES: Readonly<Record<string, readonly string[]>> = {
  "death star": ["Death Star II"],
  "death star 2": ["Death Star II"],
  "yavin": ["Yavin 4"],
  "yavin iv": ["Yavin 4"],
  "cloud city": ["Bespin"],
  "bespin - cloud city": ["Bespin"],
  "tatooine": ["Tatooine", "Tatooine - Mos Eisley", "Jabba's Palace", "Tatooine - Jabba's Palace"],
  "jabbas palace": ["Tatooine - Jabba's Palace", "Jabba's Palace"],
  "jabba's palace": ["Tatooine - Jabba's Palace", "Jabba's Palace"],
  "naboo": ["Naboo", "Naboo - Theed Palace", "Republic Venator"],
  "endor": ["Endor", "Endor - Research Station 9"],
  "starkiller": ["Starkiller Base"],
  "geonosis": ["Geonosis", "Separatist Dreadnought"],
  "jakku": ["Jakku", "Resurgent Star Destroyer"],
  "takodana": ["Takodana", "MC85 Star Cruiser"],
  "dreadnought": ["Separatist Dreadnought"],
  "separatist dreadnought": ["Separatist Dreadnought"],
  "separatist ship": ["Separatist Dreadnought"],
  "venator": ["Republic Venator"],
  "republic venator": ["Republic Venator"],
  "republic ship": ["Republic Venator"],
  "fosd": ["Resurgent Star Destroyer"],
  "first order star destroyer": ["Resurgent Star Destroyer"],
  "first order ship": ["Resurgent Star Destroyer"],
  "resurgent star destroyer": ["Resurgent Star Destroyer"],
  "mc85": ["MC85 Star Cruiser"],
  "mc85 star cruiser": ["MC85 Star Cruiser"],
  "resistance ship": ["MC85 Star Cruiser"],
  "resistance cruiser": ["MC85 Star Cruiser"],
};

const MODES: readonly ModeSpec[] = [
  {
    mode: "PlanetaryBattles",
    name: "Galactic Assault",
    maps: [
      "S5_1/Levels/MP/Geonosis_01/Geonosis_01",
      "Levels/MP/Kamino_01/Kamino_01",
      "Levels/MP/Naboo_01/Naboo_01",
      "Levels/MP/Kashyyyk_01/Kashyyyk_01",
      "Levels/MP/Tatooine_01/Tatooine_01",
      "Levels/MP/Yavin_01/Yavin_01",
      "Levels/MP/Hoth_01/Hoth_01",
      "Levels/MP/Endor_01/Endor_01",
      "Levels/MP/DeathStar02_01/DeathStar02_01",
      "Levels/MP/Jakku_01/Jakku_01",
      "Levels/MP/Takodana_01/Takodana_01",
      "Levels/MP/StarKiller_01/StarKiller_01",
      "S1/Levels/Crait_01/Crait_01",
    ],
  },
  {
    mode: "Mode1",
    name: "Supremacy",
    maps: [
      "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02",
      "S7_1/Levels/Kamino_03/Kamino_03",
      "S7_2/Levels/Naboo_03/Naboo_03",
      "S7/Levels/Kashyyyk_02/Kashyyyk_02",
      "S8/Felucia/Levels/MP/Felucia_01/Felucia_01",
      "S9_3/Scarif/Levels/MP/Scarif_02/Scarif_02",
      "S9_3/Tatooine_02/Tatooine_02",
      "Levels/MP/Yavin_01/Yavin_01",
      "S9_3/Hoth_02/Hoth_02",
      "Levels/MP/DeathStar02_01/DeathStar02_01",
      "S9/Jakku_02/Jakku_02",
      "S9/Takodana_02/Takodana_02",
      "S9/Paintball/Levels/MP/Paintball_01/Paintball_01",
      // Vanilla-broken Mode1 combos referenced by eralock-coverage manifests.
      "S9/StarKiller_02/StarKiller_02",
      "S9/Crait_CS/Crait_CS",
      "Levels/MP/Tatooine_01/Tatooine_01",
    ],
    overrides: {
      "Levels/MP/Tatooine_01/Tatooine_01": "Tatooine - Mos Eisley",
    },
  },
  {
    mode: "ModeGcGround",
    name: "Supremacy Ground",
    maps: [
      "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02",
      "S7_1/Levels/Kamino_03/Kamino_03",
      "S7_2/Levels/Naboo_03/Naboo_03",
      "S7/Levels/Kashyyyk_02/Kashyyyk_02",
      "S8/Felucia/Levels/MP/Felucia_01/Felucia_01",
      "S9_3/Scarif/Levels/MP/Scarif_02/Scarif_02",
      "S9_3/Tatooine_02/Tatooine_02",
      "Levels/MP/Yavin_01/Yavin_01",
      "S9_3/Hoth_02/Hoth_02",
      "Levels/MP/DeathStar02_01/DeathStar02_01",
      "S9/Jakku_02/Jakku_02",
      "S9/Takodana_02/Takodana_02",
      "S9/Paintball/Levels/MP/Paintball_01/Paintball_01",
    ],
  },
  {
    mode: "ModeGcSpace",
    name: "Supremacy Space",
    maps: [
      "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02",
      "S7_2/Levels/Naboo_03/Naboo_03",
      "S9/Jakku_02/Jakku_02",
      "S9/Takodana_02/Takodana_02",
    ],
    overrides: {
      "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02": "Separatist Dreadnought",
      "S7_2/Levels/Naboo_03/Naboo_03": "Republic Venator",
      "S9/Jakku_02/Jakku_02": "Resurgent Star Destroyer",
      "S9/Takodana_02/Takodana_02": "MC85 Star Cruiser",
    },
  },
  {
    mode: "SpaceBattle",
    name: "Starfighter Assault",
    maps: [
      "Levels/Space/SB_DroidBattleShip_01/SB_DroidBattleShip_01",
      "Levels/Space/SB_Kamino_01/SB_Kamino_01",
      "Levels/Space/SB_Fondor_01/SB_Fondor_01",
      "Levels/Space/SB_Endor_01/SB_Endor_01",
      "Levels/Space/SB_Resurgent_01/SB_Resurgent_01",
      "S1/Levels/Space/SB_SpaceBear_01/SB_SpaceBear_01",
    ],
  },
  {
    mode: "Blast",
    name: "Blast",
    maps: [
      "S5_1/Levels/MP/Geonosis_01/Geonosis_01",
      "Levels/MP/Kamino_01/Kamino_01",
      "Levels/MP/Naboo_01/Naboo_01",
      "Levels/MP/Naboo_02/Naboo_02",
      "Levels/MP/Kashyyyk_01/Kashyyyk_01",
      "S3/Levels/Kessel_01/Kessel_01",
      "Levels/MP/Tatooine_01/Tatooine_01",
      "Levels/MP/Yavin_01/Yavin_01",
      "Levels/MP/Hoth_01/Hoth_01",
      "S2/Levels/CloudCity_01/CloudCity_01",
      "S2_2/Levels/JabbasPalace_01/JabbasPalace_01",
      "Levels/MP/Endor_01/Endor_01",
      "S2_1/Levels/Endor_02/Endor_02",
      "Levels/MP/DeathStar02_01/DeathStar02_01",
      "Levels/MP/Jakku_01/Jakku_01",
      "Levels/MP/Takodana_01/Takodana_01",
      "Levels/MP/StarKiller_01/StarKiller_01",
      "S1/Levels/Crait_01/Crait_01",
    ],
    overrides: {
      "Levels/MP/Tatooine_01/Tatooine_01": "Tatooine - Mos Eisley",
      "Levels/MP/Naboo_02/Naboo_02": "Naboo - Palace Hangar",
      "S2_2/Levels/JabbasPalace_01/JabbasPalace_01": "Tatooine - Jabba's Palace",
      "Levels/MP/Endor_01/Endor_01": "Endor - Research Station 9",
      "S2_1/Levels/Endor_02/Endor_02": "Endor - Ewok Village",
      "Levels/MP/Naboo_01/Naboo_01": "Naboo - Theed Palace",
    },
  },
  {
    mode: "PlanetaryMissions",
    name: "Strike",
    maps: [
      "Levels/MP/Kamino_01/Kamino_01",
      "Levels/MP/Naboo_01/Naboo_01",
      "Levels/MP/Kashyyyk_01/Kashyyyk_01",
      "Levels/MP/Tatooine_01/Tatooine_01",
      "Levels/MP/Yavin_01/Yavin_01",
      "Levels/MP/Hoth_01/Hoth_01",
      "Levels/MP/Endor_01/Endor_01",
      "Levels/MP/DeathStar02_01/DeathStar02_01",
      "Levels/MP/Jakku_01/Jakku_01",
      "Levels/MP/Takodana_01/Takodana_01",
      "Levels/MP/StarKiller_01/StarKiller_01",
      "S1/Levels/Crait_01/Crait_01",
    ],
  },
  {
    mode: "Mode5",
    name: "Extraction",
    maps: [
      "S3/Levels/Kessel_01/Kessel_01",
      "S2_2/Levels/JabbasPalace_01/JabbasPalace_01",
    ],
  },
  {
    mode: "ModeC",
    name: "Jetpack Cargo",
    maps: [
      "Levels/MP/Tatooine_01/Tatooine_01",
      "Levels/MP/Yavin_01/Yavin_01",
      "S2/Levels/CloudCity_01/CloudCity_01",
    ],
  },
  {
    mode: "Mode9",
    name: "CO-OP Attack",
    singlePlayerOnly: true,
    maps: [
      "S5_1/Levels/MP/Geonosis_01/Geonosis_01",
      "Levels/MP/Kamino_01/Kamino_01",
      "S7_2/Levels/Naboo_03/Naboo_03",
      "S7/Levels/Kashyyyk_02/Kashyyyk_02",
      "S8/Felucia/Levels/MP/Felucia_01/Felucia_01",
      "S7_1/Levels/Kamino_03/Kamino_03",
      "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02",
      "S3/Levels/Kessel_01/Kessel_01",
      "S9_3/Scarif/Levels/MP/Scarif_02/Scarif_02",
      "Levels/MP/Tatooine_01/Tatooine_01",
      "Levels/MP/Yavin_01/Yavin_01",
      "Levels/MP/Hoth_01/Hoth_01",
      "S2_2/Levels/JabbasPalace_01/JabbasPalace_01",
      "Levels/MP/Endor_01/Endor_01",
      "Levels/MP/DeathStar02_01/DeathStar02_01",
      "S9/Jakku_02/Jakku_02",
      "S9/Takodana_02/Takodana_02",
      "S9/StarKiller_02/StarKiller_02",
      "S9/Paintball/Levels/MP/Paintball_01/Paintball_01",
      "S9_3/COOP_NT_MC85/COOP_NT_MC85",
      "S9_3/COOP_NT_FOSD/COOP_NT_FOSD",
    ],
    overrides: {
      "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02": "Separatist Dreadnought",
      "S7_1/Levels/Kamino_03/Kamino_03": "Republic Venator",
      "Levels/MP/Tatooine_01/Tatooine_01": "Tatooine - Mos Eisley",
      "S2_2/Levels/JabbasPalace_01/JabbasPalace_01": "Tatooine - Jabba's Palace",
    },
  },
  {
    mode: "ModeDefend",
    name: "CO-OP Defend",
    singlePlayerOnly: true,
    maps: [
      "S5_1/Levels/MP/Geonosis_01/Geonosis_01",
      "Levels/MP/Kamino_01/Kamino_01",
      "S7_2/Levels/Naboo_03/Naboo_03",
      "S7/Levels/Kashyyyk_02/Kashyyyk_02",
      "S8/Felucia/Levels/MP/Felucia_01/Felucia_01",
      "S7_1/Levels/Kamino_03/Kamino_03",
      "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02",
      "S3/Levels/Kessel_01/Kessel_01",
      "S9_3/Scarif/Levels/MP/Scarif_02/Scarif_02",
      "Levels/MP/Tatooine_01/Tatooine_01",
      "Levels/MP/Yavin_01/Yavin_01",
      "Levels/MP/Hoth_01/Hoth_01",
      "S2_2/Levels/JabbasPalace_01/JabbasPalace_01",
      "Levels/MP/Endor_01/Endor_01",
      "Levels/MP/DeathStar02_01/DeathStar02_01",
      "S9/Jakku_02/Jakku_02",
      "S9/Takodana_02/Takodana_02",
      "S9/StarKiller_02/StarKiller_02",
      "S9/Paintball/Levels/MP/Paintball_01/Paintball_01",
      "S9_3/COOP_NT_MC85/COOP_NT_MC85",
      "S9_3/COOP_NT_FOSD/COOP_NT_FOSD",
    ],
    overrides: {
      "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02": "Separatist Dreadnought",
      "S7_1/Levels/Kamino_03/Kamino_03": "Republic Venator",
      "Levels/MP/Tatooine_01/Tatooine_01": "Tatooine - Mos Eisley",
      "S2_2/Levels/JabbasPalace_01/JabbasPalace_01": "Tatooine - Jabba's Palace",
    },
  },
  {
    mode: "Mode3",
    name: "Ewok Hunt",
    maps: [
      "S2_1/Levels/Endor_02/Endor_02",
      "S8_1/Endor_04/Endor_04",
    ],
  },
  {
    mode: "HeroesVersusVillains",
    name: "Heroes Versus Villains",
    maps: [
      "S5_1/Levels/MP/Geonosis_01/Geonosis_01",
      "Levels/MP/Kamino_01/Kamino_01",
      "Levels/MP/Naboo_02/Naboo_02",
      "Levels/MP/Kashyyyk_01/Kashyyyk_01",
      "S8/Felucia/Levels/MP/Felucia_01/Felucia_01",
      "S7_2/Levels/Naboo_03/Naboo_03",
      "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02",
      "S3/Levels/Kessel_01/Kessel_01",
      "S9_3/Scarif/Levels/MP/Scarif_02/Scarif_02",
      "Levels/MP/Tatooine_01/Tatooine_01",
      "Levels/MP/Yavin_01/Yavin_01",
      "Levels/MP/Hoth_01/Hoth_01",
      "S2/Levels/CloudCity_01/CloudCity_01",
      "S2_2/Levels/JabbasPalace_01/JabbasPalace_01",
      "Levels/MP/Endor_01/Endor_01",
      "Levels/MP/DeathStar02_01/DeathStar02_01",
      "Levels/MP/Jakku_01/Jakku_01",
      "Levels/MP/Takodana_01/Takodana_01",
      "Levels/MP/StarKiller_01/StarKiller_01",
      "S9_3/Crait/Crait_02",
      "S9/Paintball/Levels/MP/Paintball_01/Paintball_01",
      "S9/Takodana_02/Takodana_02",
      "S9/Jakku_02/Jakku_02",
    ],
    overrides: {
      "Levels/MP/Tatooine_01/Tatooine_01": "Tatooine - Mos Eisley",
      "S2_2/Levels/JabbasPalace_01/JabbasPalace_01": "Tatooine - Jabba's Palace",
      "S7_2/Levels/Naboo_03/Naboo_03": "Republic Venator",
      "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02": "Separatist Dreadnought",
      "S9/Jakku_02/Jakku_02": "Resurgent Star Destroyer",
      "S9/Takodana_02/Takodana_02": "MC85 Star Cruiser",
    },
  },
  {
    mode: "Mode6",
    name: "Hero Showdown",
    maps: [
      "S5_1/Levels/MP/Geonosis_01/Geonosis_01",
      "Levels/MP/Kamino_01/Kamino_01",
      "Levels/MP/Naboo_02/Naboo_02",
      "Levels/MP/Kashyyyk_01/Kashyyyk_01",
      "S8/Felucia/Levels/MP/Felucia_01/Felucia_01",
      "S7_2/Levels/Naboo_03/Naboo_03",
      "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02",
      "S3/Levels/Kessel_01/Kessel_01",
      "S9_3/Scarif/Levels/MP/Scarif_02/Scarif_02",
      "Levels/MP/Tatooine_01/Tatooine_01",
      "Levels/MP/Yavin_01/Yavin_01",
      "Levels/MP/Hoth_01/Hoth_01",
      "S2/Levels/CloudCity_01/CloudCity_01",
      "S2_2/Levels/JabbasPalace_01/JabbasPalace_01",
      "Levels/MP/Endor_01/Endor_01",
      "Levels/MP/DeathStar02_01/DeathStar02_01",
      "Levels/MP/Jakku_01/Jakku_01",
      "Levels/MP/Takodana_01/Takodana_01",
      "Levels/MP/StarKiller_01/StarKiller_01",
      "S9_3/Crait/Crait_02",
      "S9/Paintball/Levels/MP/Paintball_01/Paintball_01",
      "S9/Takodana_02/Takodana_02",
      "S9/Jakku_02/Jakku_02",
    ],
    overrides: {
      "Levels/MP/Tatooine_01/Tatooine_01": "Tatooine - Mos Eisley",
      "S2_2/Levels/JabbasPalace_01/JabbasPalace_01": "Tatooine - Jabba's Palace",
      "S7_2/Levels/Naboo_03/Naboo_03": "Republic Venator",
      "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02": "Separatist Dreadnought",
      "S9/Jakku_02/Jakku_02": "Resurgent Star Destroyer",
      "S9/Takodana_02/Takodana_02": "MC85 Star Cruiser",
    },
  },
  {
    mode: "Mode7",
    name: "Hero Starfighters",
    maps: [
      "Levels/Space/SB_DroidBattleShip_01/SB_DroidBattleShip_01",
      "Levels/Space/SB_Kamino_01/SB_Kamino_01",
      "Levels/Space/SB_Fondor_01/SB_Fondor_01",
      "Levels/Space/SB_Endor_01/SB_Endor_01",
      "Levels/Space/SB_Resurgent_01/SB_Resurgent_01",
      "S1/Levels/Space/SB_SpaceBear_01/SB_SpaceBear_01",
    ],
  },
];

function normKey(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Resolves plain-English map and gamemode names to Kyber Frostbite ids and back. */
export class MapCatalog {
  private static _instance: MapCatalog | undefined;
  private readonly modesByKey = new Map<string, ModeSpec>();
  private readonly modesById = new Map<string, ModeSpec>();
  private readonly pairMap = new Map<string, ResolvedBattlePair>();
  private readonly reverseMap = new Map<string, ResolvedBattlePair>();

  private constructor() {
    for (const spec of MODES) {
      this.modesByKey.set(normKey(spec.name), spec);
      this.modesById.set(spec.mode, spec);
      for (const levelPath of spec.maps) {
        const mapName = spec.overrides?.[levelPath] ?? LEVEL_NAMES[levelPath];
        if (!mapName) continue;
        const resolved: ResolvedBattlePair = {
          map: levelPath,
          mode: spec.mode,
          mapName,
          modeName: spec.name,
        };
        this.pairMap.set(`${normKey(spec.name)}::${normKey(mapName)}`, resolved);
        this.reverseMap.set(`${spec.mode}::${levelPath}`, resolved);
      }
    }
  }

  /** Shared canonical map and mode catalog. */
  static get instance(): MapCatalog {
    MapCatalog._instance ??= new MapCatalog();
    return MapCatalog._instance;
  }

  /** Finds a gamemode entry by plain-English name (case-insensitive). */
  findModeName(gamemode: string): string | undefined {
    return this.modesByKey.get(normKey(gamemode))?.name;
  }

  /** Canonical plain-English gamemode names. */
  listGamemodes(): string[] {
    return MODES.map((m) => m.name);
  }

  /** True when a Kyber mode id (e.g. "Mode9") or a plain-English gamemode name is CO-OP, i.e. singleplayer only. */
  isSinglePlayerOnly(mode: string): boolean {
    const spec = this.modesById.get(mode) ?? this.modesByKey.get(normKey(mode));
    return spec?.singlePlayerOnly === true;
  }

  /** Plain-English names of the singleplayer-only (CO-OP) gamemodes. */
  singlePlayerOnlyGamemodes(): string[] {
    return MODES.filter((m) => m.singlePlayerOnly === true).map((m) => m.name);
  }

  /** Valid plain-English map names for one gamemode. */
  mapsForGamemode(gamemode: string): string[] {
    const spec = this.modesByKey.get(normKey(gamemode));
    if (!spec) return [];
    return spec.maps
      .map((path) => spec.overrides?.[path] ?? LEVEL_NAMES[path])
      .filter((name): name is string => Boolean(name));
  }

  /** Resolves a plain-English (map, gamemode) pair into Kyber ids, or returns undefined. */
  resolve(mapInput: string, gamemodeInput: string): ResolvedBattlePair | undefined {
    const spec = this.modesByKey.get(normKey(gamemodeInput));
    if (!spec) return undefined;
    const modeKey = normKey(spec.name);
    const mapKey = normKey(mapInput);
    const direct = this.pairMap.get(`${modeKey}::${mapKey}`);
    if (direct) return direct;

    const aliasTargets = MAP_ALIASES[mapKey];
    if (aliasTargets) {
      for (const candidate of aliasTargets) {
        const hit = this.pairMap.get(`${modeKey}::${normKey(candidate)}`);
        if (hit) return hit;
      }
    }
    return undefined;
  }

  /** Resolves already-normalized Kyber (map, mode) ids back to plain-English labels. */
  byIds(kyberMapId: string, kyberModeId: string): ResolvedBattlePair | undefined {
    return this.reverseMap.get(`${kyberModeId}::${kyberMapId}`);
  }
}
