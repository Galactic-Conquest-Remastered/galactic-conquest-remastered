// GameplayConfigService import, patch, and resolved credit helpers.
import { describe, expect, it } from "vitest";
import { DEFAULT_GAMEPLAY } from "@shared/gameplay/schema.js";
import { GameplayConfigService } from "./GameplayConfigService.js";

describe("GameplayConfigService", () => {
  const service = GameplayConfigService.instance;

  it("parses the shipped default and round-trips export", () => {
    const parsed = service.parseJson(service.stringify(DEFAULT_GAMEPLAY));
    expect(parsed.isOk).toBe(true);
    if (parsed.isOk) expect(parsed.value.shipCost).toBe(3);
  });

  it("returns typed errors for invalid JSON", () => {
    const bad = service.parseJson("{");
    expect(bad.isErr).toBe(true);
  });

  it("applies a nested patch without replacing the rest", () => {
    const next = service.applyPatch(DEFAULT_GAMEPLAY, { maxShips: 6, lossReward: 0.4 });
    expect(next.isOk).toBe(true);
    if (!next.isOk) return;
    expect(next.value.maxShips).toBe(6);
    expect(next.value.lossReward).toBe(0.4);
    expect(next.value.itemCosts["empire-death-trooper"]).toBe(1);
  });

  it("resolves default credits to today's numbers", () => {
    expect(service.startingCredits(DEFAULT_GAMEPLAY)).toBe(0);
    expect(service.shipCredits(DEFAULT_GAMEPLAY)).toBe(3000);
    expect(service.itemCredits(DEFAULT_GAMEPLAY, "galactic-empire", "empire-death-trooper", "reinforcements")).toBe(1000);
    expect(service.winCredits(DEFAULT_GAMEPLAY, 1.2)).toBe(1200);
    expect(service.lossCredits(DEFAULT_GAMEPLAY, 2)).toBe(400);
  });

  it("scales shop, upgrade, and fleet credits by the price multiplier", () => {
    const doubled = service.applyPatch(DEFAULT_GAMEPLAY, { priceMultiplier: 2 });
    expect(doubled.isOk).toBe(true);
    if (!doubled.isOk) return;
    expect(service.itemCredits(doubled.value, "galactic-empire", "empire-death-trooper", "reinforcements")).toBe(2000);
    expect(service.shipCredits(doubled.value)).toBe(6000);
    expect(service.winCredits(doubled.value, 1)).toBe(1000);
  });

  it("prices reinforcements from the Battlefront+ table only when the campaign runs it", () => {
    const bfPlus = { battlefrontPlus: true };
    const credits = (config: typeof DEFAULT_GAMEPLAY, item: string, category: "reinforcements" | "heroes", mods?: { battlefrontPlus: boolean }) =>
      service.itemCredits(config, "galactic-empire", item, category, undefined, mods);
    expect(credits(DEFAULT_GAMEPLAY, "empire-death-trooper", "reinforcements")).toBe(1000);
    expect(credits(DEFAULT_GAMEPLAY, "empire-death-trooper", "reinforcements", bfPlus)).toBe(1000);
    expect(credits(DEFAULT_GAMEPLAY, "empire-isb-agent", "reinforcements", bfPlus)).toBe(750);
    expect(credits(DEFAULT_GAMEPLAY, "empire-isb-agent", "reinforcements")).toBe(800);
    expect(credits(DEFAULT_GAMEPLAY, "vader", "heroes", bfPlus)).toBe(4500);
    const host = service.applyPatch(DEFAULT_GAMEPLAY, {
      factionDefaults: { "galactic-empire": { itemCosts: { "empire-death-trooper": 2 } } },
      modCosts: { "battlefront-plus": { itemCosts: { "empire-isb-agent": 0.6 } } },
    });
    expect(host.isOk).toBe(true);
    if (!host.isOk) return;
    expect(credits(host.value, "empire-death-trooper", "reinforcements", bfPlus)).toBe(2000);
    expect(credits(host.value, "empire-isb-agent", "reinforcements", bfPlus)).toBe(600);
    expect(host.value.modCosts["battlefront-plus"]?.itemCosts["empire-rocket-trooper"]).toBe(1);
  });

  it("prices a purchase from the unlock tables only in unlock mode", () => {
    expect(service.itemCredits(DEFAULT_GAMEPLAY, "rebel-alliance", "luke", "heroes")).toBe(3500);
    const unlock = service.applyPatch(DEFAULT_GAMEPLAY, {
      modes: { hero: "unlock" },
      factionDefaults: { "rebel-alliance": { unlockCosts: { leia: 3 } } },
    });
    expect(unlock.isOk).toBe(true);
    if (!unlock.isOk) return;
    expect(service.itemCredits(unlock.value, "rebel-alliance", "luke", "heroes")).toBe(7000);
    expect(service.itemCredits(unlock.value, "rebel-alliance", "han", "heroes")).toBe(6000);
    expect(service.itemCredits(unlock.value, "rebel-alliance", "leia", "heroes")).toBe(3000);
    expect(service.itemCredits(unlock.value, "rebel-alliance", "mystery", "heroes")).toBe(6000);
    expect(service.itemCredits(unlock.value, "rebel-alliance", "rebel-rocket-trooper", "reinforcements")).toBe(650);
    expect(unlock.value.factionDefaults["rebel-alliance"]?.unlockCosts?.leia).toBe(3);
  });
});
