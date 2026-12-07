// Unit tests for lobby-size pack scaling and effective per-side player count calculation.
import { describe, expect, it } from "vitest";
import { PackScaling } from "./packScaling.js";
import { DEFAULT_GAMEPLAY, mergeGameplay } from "./schema.js";

function player(side: "a" | "b" | null, role: "player" | "observer" = "player") {
  return { side, role };
}

describe("PackScaling", () => {
  const scaling = PackScaling.instance;

  it("computes effective players per side via ceil of both teams' average", () => {
    // 1 vs 0 -> ceil(0.5) = 1
    expect(scaling.humanAveragePerSide({ p0: player("a") })).toBe(1);
    // 5 vs 6 -> ceil(5.5) = 6
    const asymmetric: Record<string, ReturnType<typeof player>> = {};
    for (let i = 0; i < 5; i += 1) asymmetric[`a${i}`] = player("a");
    for (let i = 0; i < 6; i += 1) asymmetric[`b${i}`] = player("b");
    expect(scaling.humanAveragePerSide(asymmetric)).toBe(6);
    // Observers and unassigned seats do not inflate the average
    asymmetric.obs1 = player("a", "observer");
    asymmetric.spec2 = player(null, "player");
    expect(scaling.humanAveragePerSide(asymmetric)).toBe(6);
  });

  it("uses the frozen turn snapshot when present, else the human average", () => {
    const players = { p0: player("a"), p1: player("b") };
    expect(scaling.turnEffectivePlayersPerSide({ players })).toBe(1);
    expect(scaling.turnEffectivePlayersPerSide({ players, turn: { packPlayersPerSide: 3 } })).toBe(3);
  });

  it("sizes reinforcements and vehicles as base + per player, rounded, while keeping heroes at 1", () => {
    // Defaults: reinforcements 8 + 0.4n, vehicles 2 + 0.15n.
    expect(scaling.packSizeForCategory("reinforcements", 1, DEFAULT_GAMEPLAY)).toBe(8);
    expect(scaling.packSizeForCategory("reinforcements", 6, DEFAULT_GAMEPLAY)).toBe(10);
    expect(scaling.packSizeForCategory("reinforcements", 13, DEFAULT_GAMEPLAY)).toBe(13);
    expect(scaling.packSizeForCategory("reinforcements", 25, DEFAULT_GAMEPLAY)).toBe(18);
    expect(scaling.packSizeForCategory("vehicles", 1, DEFAULT_GAMEPLAY)).toBe(2);
    expect(scaling.packSizeForCategory("vehicles", 21, DEFAULT_GAMEPLAY)).toBe(5);

    // Heroes never scale regardless of lobby size
    expect(scaling.packSizeForCategory("heroes", 1, DEFAULT_GAMEPLAY)).toBe(1);
    expect(scaling.packSizeForCategory("heroes", 32, DEFAULT_GAMEPLAY)).toBe(1);
  });

  it("rounds halves up and keeps every pack between 1 and the cap", () => {
    expect(scaling.sizeFor({ base: 2, perPlayer: 0.5 }, 1)).toBe(3);
    expect(scaling.sizeFor({ base: 0, perPlayer: 0 }, 10)).toBe(1);
    expect(scaling.sizeFor({ base: 60, perPlayer: 16 }, 32)).toBe(64);
  });

  it("respects unlock mode and custom formulas, merging one field at a time", () => {
    const unlockReinforcements = mergeGameplay(DEFAULT_GAMEPLAY, {
      modes: { reinforcement: "unlock" },
    });
    expect(scaling.packSizeForCategory("reinforcements", 30, unlockReinforcements)).toBe(1);
    expect(scaling.packSizeForCategory("vehicles", 30, unlockReinforcements)).toBe(7);

    const custom = mergeGameplay(DEFAULT_GAMEPLAY, {
      packScaling: { reinforcements: { base: 2 }, tiers: [{ minPlayersPerSide: 1 }] },
    });
    expect(custom.packScaling.reinforcements).toEqual({ base: 2, perPlayer: 0.4 });
    expect(custom.packScaling.vehicles).toEqual({ base: 2, perPlayer: 0.15 });
    expect(scaling.packSizeForCategory("reinforcements", 10, custom)).toBe(6);
    expect(scaling.packSizeForCategory("heroes", 10, custom)).toBe(1);
  });
});
