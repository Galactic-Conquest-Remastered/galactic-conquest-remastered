// Unit tests for plain-English MapCatalog resolution, overrides, aliases, and reverse lookups.
import { describe, expect, it } from "vitest";
import { MapCatalog } from "./mapCatalog.js";

describe("MapCatalog", () => {
  const catalog = MapCatalog.instance;

  it("lists all 15 canonical Kyber gamemodes", () => {
    const modes = catalog.listGamemodes();
    expect(modes).toHaveLength(15);
    expect(modes).toContain("Galactic Assault");
    expect(modes).toContain("Supremacy");
    expect(modes).toContain("Starfighter Assault");
    expect(modes).toContain("Blast");
    expect(modes).toContain("Heroes Versus Villains");
  });

  it("resolves plain-English names case-insensitively and handles mode-specific overrides", () => {
    const gaGeonosis = catalog.resolve("geonosis", "galactic assault");
    expect(gaGeonosis).toEqual({
      map: "S5_1/Levels/MP/Geonosis_01/Geonosis_01",
      mode: "PlanetaryBattles",
      mapName: "Geonosis",
      modeName: "Galactic Assault",
    });

    const csGeonosis = catalog.resolve("Geonosis", "Supremacy");
    expect(csGeonosis).toEqual({
      map: "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02",
      mode: "Mode1",
      mapName: "Geonosis",
      modeName: "Supremacy",
    });

    const hothGa = catalog.resolve("Hoth", "Galactic Assault");
    expect(hothGa).toMatchObject({
      map: "Levels/MP/Hoth_01/Hoth_01",
      mode: "PlanetaryBattles",
      mapName: "Hoth",
    });
  });

  it("resolves aliases and performs reverse lookup by Kyber ids", () => {
    const ds2 = catalog.resolve("death star", "Galactic Assault");
    expect(ds2?.map).toBe("Levels/MP/DeathStar02_01/DeathStar02_01");
    expect(ds2?.mapName).toBe("Death Star II");

    const yavin = catalog.resolve("Yavin", "Supremacy");
    expect(yavin?.map).toBe("Levels/MP/Yavin_01/Yavin_01");
    expect(yavin?.mapName).toBe("Yavin 4");

    expect(
      catalog.byIds("Levels/Space/SB_Fondor_01/SB_Fondor_01", "SpaceBattle"),
    ).toEqual({
      map: "Levels/Space/SB_Fondor_01/SB_Fondor_01",
      mode: "SpaceBattle",
      mapName: "Fondor",
      modeName: "Starfighter Assault",
    });
  });

  it("returns undefined for incompatible map/mode pairs or unknown names", () => {
    expect(catalog.resolve("Fondor", "Galactic Assault")).toBeUndefined();
    expect(catalog.resolve("Coruscant", "Galactic Assault")).toBeUndefined();
    expect(catalog.resolve("Jakku", "Unknown Mode")).toBeUndefined();
  });

  it("enumerates valid maps for a gamemode", () => {
    const starfighterMaps = catalog.mapsForGamemode("Starfighter Assault");
    expect(starfighterMaps).toContain("Fondor");
    expect(starfighterMaps).toContain("Ryloth");
    expect(starfighterMaps).not.toContain("Geonosis");
  });

  it("resolves all four Supremacy Space ship maps and aliases while excluding ground-only maps", () => {
    expect(catalog.mapsForGamemode("Supremacy Space")).toEqual([
      "Separatist Dreadnought",
      "Republic Venator",
      "Resurgent Star Destroyer",
      "MC85 Star Cruiser",
    ]);

    expect(catalog.resolve("Separatist Dreadnought", "Supremacy Space")?.map).toBe(
      "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02",
    );
    expect(catalog.resolve("Republic Venator", "Supremacy Space")?.map).toBe(
      "S7_2/Levels/Naboo_03/Naboo_03",
    );
    expect(catalog.resolve("Resurgent Star Destroyer", "Supremacy Space")?.map).toBe(
      "S9/Jakku_02/Jakku_02",
    );
    expect(catalog.resolve("MC85 Star Cruiser", "Supremacy Space")?.map).toBe(
      "S9/Takodana_02/Takodana_02",
    );

    expect(catalog.resolve("dreadnought", "Supremacy Space")?.mapName).toBe(
      "Separatist Dreadnought",
    );
    expect(catalog.resolve("venator", "Supremacy Space")?.mapName).toBe(
      "Republic Venator",
    );
    expect(catalog.resolve("fosd", "Supremacy Space")?.mapName).toBe(
      "Resurgent Star Destroyer",
    );
    expect(catalog.resolve("mc85", "Supremacy Space")?.mapName).toBe(
      "MC85 Star Cruiser",
    );
    expect(catalog.resolve("Geonosis", "Supremacy Space")?.map).toBe(
      "S6_2/Geonosis_02/Levels/Geonosis_02/Geonosis_02",
    );

    expect(
      catalog.byIds("S7_2/Levels/Naboo_03/Naboo_03", "ModeGcSpace")?.mapName,
    ).toBe("Republic Venator");

    expect(catalog.resolve("Yavin 4", "Supremacy Space")).toBeUndefined();
    expect(catalog.resolve("Kamino", "Supremacy Space")).toBeUndefined();
    expect(catalog.resolve("Felucia", "Supremacy Space")).toBeUndefined();
  });
});
