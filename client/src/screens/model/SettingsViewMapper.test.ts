// SettingsViewMapper round-trip and validation coverage.
import { describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "@shared/game/settings.js";
import { ShippedCatalog } from "../../app/ShippedCatalog.js";
import { SettingsViewMapper } from "./SettingsViewMapper.js";

describe("SettingsViewMapper", () => {
  const mapper = SettingsViewMapper.instance;

  it("names presets by their factions and shows an older non-preset matchup as its pair", () => {
    expect(mapper.matchupPresetLabel({ a: "galactic-empire", b: "rebel-alliance" })).toBe("Rebels vs Empire");
    expect(mapper.matchupPresetLabel({ a: "separatist-alliance", b: "galactic-empire" })).toBe("Empire vs Separatists");
    expect(mapper.matchupPresetLabel({ a: "galactic-republic", b: "first-order" })).toBe("Republic vs First Order");
    expect(mapper.matchupPresetLabel({ a: "rebel-alliance", b: "galactic-republic" })).toBe("Rebel Alliance vs Galactic Republic");
  });

  it("names each side's bot aim slider after its faction", () => {
    const factions = ["rebel-alliance", "galactic-empire", "galactic-republic", "separatist-alliance", "resistance", "first-order"];
    expect(factions.map((faction) => mapper.factionBotAimLabel(faction))).toEqual(
      ["Rebel", "Imperial", "Republic", "Separatist", "Resistance", "First Order"].map((name) => `${name} bot aim`),
    );
  });

  it("offers only the six matchups with a shipped EraLock, three of them playable on native maps", () => {
    const presets = ShippedCatalog.instance.listMatchupPresets();
    expect(presets.map((preset) => preset.id)).toEqual(["galactic-civil-war", "clone-wars", "first-order-war", "empire-cis", "republic-empire", "republic-first-order"]);
    expect(presets.filter((preset) => preset.sameEra).map((preset) => preset.id)).toEqual([
      "galactic-civil-war",
      "clone-wars",
      "first-order-war",
    ]);
  });

  it("rejects identical factions on both sides", () => {
    const errors = mapper.validatePatch(DEFAULT_SETTINGS, {
      factions: { a: "galactic-empire", b: "galactic-empire" },
    });
    expect(errors.factions ?? errors.matchup).toBeTruthy();
  });

  it("maps turn minutes and seconds", () => {
    expect(mapper.turnMinutesFromSeconds(600)).toBe(10);
    expect(mapper.turnSecondsFromMinutes(10)).toBe(600);
  });

  it("surfaces zod validation on bad maxPlayers", () => {
    const errors = mapper.validatePatch(DEFAULT_SETTINGS, { maxPlayers: 1 });
    expect(errors.maxPlayers).toBeTruthy();
    expect(
      mapper.validatePatch(DEFAULT_SETTINGS, {
        allowAiReinforcements: true,
        botFillTeams: true,
        botFillCapacity: true,
      }),
    ).toEqual({});
  });

  it("rejects reward scale outside range", () => {
    expect(
      mapper.validatePatch(DEFAULT_SETTINGS, { gameplay: { scale: 0 } }).rewardScalePercent,
    ).toBeTruthy();
  });

  it("round-trips win condition labels and gates capital", () => {
    for (const mode of mapper.winConditionOptions()) {
      expect(mapper.winConditionFromLabel(mapper.winConditionLabel(mode))).toBe(mode);
    }
    expect(mapper.gatedWinCondition("capital", false)).toBe("all-planets");
    expect(mapper.gatedWinCondition("capital", true)).toBe("capital");
    expect(mapper.gatedWinCondition("all-planets", false)).toBe("all-planets");
  });

  it("refuses bot aim and AI income outside their ranges", () => {
    expect(mapper.validatePatch(DEFAULT_SETTINGS, { botAim: 7 }).botAim).toBeDefined();
    expect(mapper.validatePatch(DEFAULT_SETTINGS, { aiIncomePercent: 50 }).aiIncomePercent).toBeDefined();
    expect(mapper.validatePatch(DEFAULT_SETTINGS, { botAim: 0, aiIncomePercent: 500 })).toEqual({});
  });

  it("clamps max ships and rejects values outside the schema", () => {
    expect(mapper.stepMaxShips(1, -1)).toBe(1);
    expect(mapper.stepMaxShips(3, 1)).toBe(4);
    expect(mapper.stepMaxShips(16, 1)).toBe(16);
    expect(mapper.stepComebackLosses(0, -1)).toBe(0);
    expect(mapper.stepComebackLosses(2, 1)).toBe(3);
    expect(mapper.stepComebackLosses(10, 1)).toBe(10);
    expect([0, 1, 2].map((n) => mapper.comebackLossesLabel(n))).toEqual(["Off", "1 loss", "2 losses"]);
    expect(mapper.validatePatch(DEFAULT_SETTINGS, { gameplay: { maxShips: 0 } }).maxShips).toBeTruthy();
    expect(
      mapper.validatePatch(DEFAULT_SETTINGS, { winCondition: "nope" }).winCondition,
    ).toBeTruthy();
  });

  it("passes native-maps mode to matchup coverage validation when expandedMaps is off", () => {
    const spy = vi.spyOn(ShippedCatalog.instance, "validateMatchupCoverage").mockReturnValue([]);
    try {
      mapper.validate({ ...DEFAULT_SETTINGS, expandedMaps: false }, false);
      expect(spy).toHaveBeenLastCalledWith(
        DEFAULT_SETTINGS.galaxyId,
        DEFAULT_SETTINGS.factions.a,
        DEFAULT_SETTINGS.factions.b,
        false,
        true,
      );
      mapper.validate({ ...DEFAULT_SETTINGS, expandedMaps: true }, true);
      expect(spy).toHaveBeenLastCalledWith(
        DEFAULT_SETTINGS.galaxyId,
        DEFAULT_SETTINGS.factions.a,
        DEFAULT_SETTINGS.factions.b,
        true,
        false,
      );
    } finally {
      spy.mockRestore();
    }
  });
});
