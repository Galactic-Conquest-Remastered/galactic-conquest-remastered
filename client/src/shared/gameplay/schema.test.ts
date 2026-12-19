// Gameplay config parse and merge/replace tests.
import { describe, expect, it } from "vitest";
import {
  DEFAULT_GAMEPLAY,
  GameplayConfigSchema,
  isFullGameplayConfig,
  mergeGameplay,
} from "./schema.js";

describe("GameplayConfigSchema", () => {
  it("parses the shipped default", () => {
    expect(GameplayConfigSchema.parse({})).toMatchObject({
      scale: 1000,
      winReward: 1,
      lossReward: 0.2,
      defendReward: 0.4,
      conquerPercent: 50,
      startingUnits: 0,
      shipCost: 3,
      turnSeconds: 180,
      maxShips: 3,
    });
    expect(DEFAULT_GAMEPLAY.elections.petitionMinimum).toBe(3);
    expect(GameplayConfigSchema.parse({ turnSeconds: 90 }).itemCosts["empire-death-trooper"]).toBe(1);
    const parsed = GameplayConfigSchema.parse({});
    parsed.loadout.a.counts.trooper = 1;
    parsed.loadout.a.unlocked.push("luke");
    expect(parsed.loadout.b.counts.trooper).toBeUndefined();
    expect(parsed.loadout.b.unlocked).toEqual([]);
  });

  it("deep-merges a patch and replaces a full imported config", () => {
    const patched = mergeGameplay(DEFAULT_GAMEPLAY, { scale: 2000, maxShips: 5 });
    expect(patched.scale).toBe(2000);
    expect(patched.maxShips).toBe(5);
    expect(patched.itemCosts["empire-death-trooper"]).toBe(1);
    const imported = { ...DEFAULT_GAMEPLAY, scale: 500, itemCosts: { "empire-death-trooper": 0.5 } };
    expect(isFullGameplayConfig(imported)).toBe(true);
    const replaced = mergeGameplay(DEFAULT_GAMEPLAY, imported);
    expect(replaced.scale).toBe(500);
    expect(replaced.itemCosts["empire-death-trooper"]).toBe(0.5);
    expect(replaced.itemCosts.vader).toBeUndefined();
  });
});
