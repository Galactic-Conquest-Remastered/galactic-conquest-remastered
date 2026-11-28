// Tests for weighted and fixed battle link resolution.
import { describe, expect, it } from "vitest";
import { ModeRoller } from "./modeRoller.js";
import type { NormalizedBattleLink } from "./schema.js";

/** Deterministic RNG returning a fixed sequence in [0,1). */
class SequenceRandom {
  constructor(private readonly values: number[]) {}

  private index = 0;

  Number(): number {
    const value = this.values[this.index] ?? 0;
    this.index += 1;
    return value;
  }
}

describe("ModeRoller", () => {
  const roller = ModeRoller.instance;

  it("returns fixed battle links unchanged", () => {
    const spec: NormalizedBattleLink = {
      kind: "fixed",
      map: "Levels/MP/Jakku_01/Jakku_01",
      mode: "PlanetaryBattles",
      mapName: "Jakku",
      modeName: "Galactic Assault",
    };
    expect(roller.resolve(spec, { Number: () => 0.99 })).toEqual(spec);
  });

  it("picks weighted options using cumulative thresholds", () => {
    const spec: NormalizedBattleLink = {
      kind: "weighted",
      options: [
        {
          map: "Levels/MP/Yavin_01/Yavin_01",
          mode: "PlanetaryBattles",
          mapName: "Yavin 4",
          modeName: "Galactic Assault",
          weight: 30,
        },
        {
          map: "Levels/MP/Yavin_01/Yavin_01",
          mode: "Mode1",
          mapName: "Yavin 4",
          modeName: "Supremacy",
          weight: 70,
        },
      ],
    };
    expect(roller.resolve(spec, new SequenceRandom([0])).mode).toBe("PlanetaryBattles");
    expect(roller.resolve(spec, new SequenceRandom([0.29])).mode).toBe("PlanetaryBattles");
    expect(roller.resolve(spec, new SequenceRandom([0.31])).mode).toBe("Mode1");
    expect(roller.resolve(spec, new SequenceRandom([0.999])).mode).toBe("Mode1");
  });

  it("handles float weights and non-integer totals", () => {
    const spec: NormalizedBattleLink = {
      kind: "weighted",
      options: [
        {
          map: "Levels/MP/Hoth_01/Hoth_01",
          mode: "PlanetaryBattles",
          mapName: "Hoth",
          modeName: "Galactic Assault",
          weight: 0.2,
        },
        {
          map: "Levels/MP/Hoth_01/Hoth_01",
          mode: "Mode1",
          mapName: "Hoth",
          modeName: "Supremacy",
          weight: 0.8,
        },
      ],
    };
    const counts = { PlanetaryBattles: 0, Mode1: 0 };
    for (let i = 0; i < 1000; i += 1) {
      const pick = roller.resolve(spec, { Number: () => i / 1000 });
      counts[pick.mode as "PlanetaryBattles" | "Mode1"] += 1;
    }
    expect(counts.PlanetaryBattles).toBeGreaterThan(100);
    expect(counts.Mode1).toBeGreaterThan(600);
  });

  it("uses the final bucket at the exact total-weight boundary", () => {
    const spec: NormalizedBattleLink = {
      kind: "weighted",
      options: [
        {
          map: "Levels/MP/Jakku_01/Jakku_01",
          mode: "PlanetaryBattles",
          mapName: "Jakku",
          modeName: "Galactic Assault",
          weight: 1,
        },
        {
          map: "Levels/MP/Jakku_01/Jakku_01",
          mode: "Mode1",
          mapName: "Jakku",
          modeName: "Supremacy",
          weight: 1,
        },
      ],
    };
    expect(roller.resolve(spec, { Number: () => 1 }).mode).toBe("Mode1");
  });
});
