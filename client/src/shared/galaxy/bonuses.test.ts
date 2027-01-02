// Unit tests for planet bonus schemas, shop discounts, unlocks, grants, and faction scopes.
import { describe, expect, it } from "vitest";
import { Bonuses, PlanetBonusSchema, packCount, soldInPacks } from "./bonuses.js";

describe("PlanetBonusSchema", () => {
  it("parses battle income, shipyard, trade hub, and recruitment center rows", () => {
    expect(PlanetBonusSchema.parse({ type: "battle-income", percent: 25 })).toEqual({
      type: "battle-income",
      percent: 25,
    });
    expect(PlanetBonusSchema.parse({ type: "shipyard", percent: 50 })).toEqual({ type: "shipyard", percent: 50 });
    expect(PlanetBonusSchema.parse({ type: "shipyard", percent: 0 })).toEqual({ type: "shipyard", percent: 0 });
    expect(PlanetBonusSchema.parse({ type: "trade-hub", units: 0.25 })).toEqual({ type: "trade-hub", units: 0.25 });
    expect(PlanetBonusSchema.parse({ type: "recruitment-center", itemId: "atst", amount: 2 })).toEqual({
      type: "recruitment-center",
      itemId: "atst",
      amount: 2,
    });
    expect(PlanetBonusSchema.safeParse({ type: "battle-income", percent: 0 }).success).toBe(false);
    expect(PlanetBonusSchema.safeParse({ type: "battle-income", percent: 10, credits: 250 }).success).toBe(false);
    expect(PlanetBonusSchema.safeParse({ type: "shipyard", percent: 101 }).success).toBe(false);
    expect(PlanetBonusSchema.safeParse({ type: "trade-hub", units: 0 }).success).toBe(false);
    expect(PlanetBonusSchema.safeParse({ type: "recruitment-center", itemId: "atst", amount: 0 }).success).toBe(false);
  });

  it("rejects the retired prosperous and weapons-contractor types", () => {
    expect(PlanetBonusSchema.safeParse({ type: "prosperous" }).success).toBe(false);
    expect(PlanetBonusSchema.safeParse({ type: "weapons-contractor" }).success).toBe(false);
  });

  it("parses a shop discount and rejects extra fields", () => {
    expect(
      PlanetBonusSchema.parse({
        type: "shop-discount",
        itemId: "death",
        percent: 10,
      }),
    ).toEqual({ type: "shop-discount", itemId: "death", percent: 10 });
    expect(
      PlanetBonusSchema.parse({
        type: "shop-discount",
        itemId: "star-level",
        percent: 20,
      }),
    ).toMatchObject({ itemId: "star-level" });
    expect(
      PlanetBonusSchema.safeParse({
        type: "shop-discount",
        itemId: "death",
        percent: 10,
        credits: 0,
      }).success,
    ).toBe(false);
    expect(
      PlanetBonusSchema.safeParse({
        type: "shop-discount",
        itemId: "Death Trooper",
        percent: 10,
      }).success,
    ).toBe(false);
  });
});

describe("Bonuses", () => {
  it("stacks percent off the same item and floors the discounted price", () => {
    const rows = [
      { type: "shop-discount" as const, itemId: "death", percent: 10 },
      { type: "shop-discount" as const, itemId: "death", percent: 10 },
      { type: "shop-discount" as const, itemId: "star-level", percent: 20 },
    ];
    expect(Bonuses.instance.percentOff(rows, "death")).toBe(20);
    expect(Bonuses.instance.percentOff(rows, "star-level")).toBe(20);
    expect(Bonuses.instance.percentOff(rows, "trooper")).toBe(0);
    expect(Bonuses.instance.priceAfter(250, 10)).toBe(225);
    expect(Bonuses.instance.priceAfter(200, 20)).toBe(160);
    expect(Bonuses.instance.priceAfter(0, 20)).toBe(0);
    expect(Bonuses.instance.priceAfter(100, 100)).toBe(1);
  });

  it("parses unlock and grant rows", () => {
    expect(PlanetBonusSchema.parse({ type: "unlock", itemId: "commando" })).toEqual({
      type: "unlock",
      itemId: "commando",
    });
    expect(PlanetBonusSchema.parse({ type: "grant", itemId: "trooper" })).toEqual({
      type: "grant",
      itemId: "trooper",
    });
    expect(
      PlanetBonusSchema.parse({ type: "grant", itemId: "luke", qty: 1 }),
    ).toEqual({ type: "grant", itemId: "luke", qty: 1 });
    expect(PlanetBonusSchema.safeParse({ type: "unlock", itemId: "Commando" }).success).toBe(false);
    expect(PlanetBonusSchema.safeParse({ type: "grant", itemId: "trooper", qty: 0 }).success).toBe(
      false,
    );
  });

  it("parses a percent recruitment center and refuses both or neither number", () => {
    const row = { type: "recruitment-center" as const, itemId: "atst" };
    expect(PlanetBonusSchema.parse({ ...row, percent: 25 })).toEqual({ ...row, percent: 25 });
    expect(PlanetBonusSchema.safeParse({ ...row, percent: 101 }).success).toBe(false);
    expect(PlanetBonusSchema.safeParse({ ...row, percent: 25, amount: 2 }).success).toBe(false);
    expect(PlanetBonusSchema.safeParse(row).success).toBe(false);
  });

  it("parses a pack grant and refuses a row with both amounts", () => {
    expect(PlanetBonusSchema.parse({ type: "grant", itemId: "trooper", packs: 2 })).toEqual({ type: "grant", itemId: "trooper", packs: 2 });
    expect(PlanetBonusSchema.safeParse({ type: "grant", itemId: "trooper", packs: 0 }).success).toBe(false);
    expect(PlanetBonusSchema.safeParse({ type: "grant", itemId: "trooper", packs: 1, qty: 10 }).success).toBe(false);
  });

  it("scales a pack grant by the pack and leaves an old exact count alone", () => {
    const rows = [
      { type: "grant" as const, itemId: "trooper", packs: 2 },
      { type: "grant" as const, itemId: "trooper", qty: 5 },
      { type: "grant" as const, itemId: "trooper" },
    ];
    expect(Bonuses.instance.grantedQty(rows, "trooper", undefined, 8)).toBe(2 * 8 + 5 + 1);
    expect(Bonuses.instance.grantedQty(rows, "trooper")).toBe(2 + 5 + 1);
    expect(packCount(1)).toBe("1 pack");
    expect(packCount(3)).toBe("3 packs");
    expect(["reinforcements", "vehicles", "heroes", "upgrades"].map(soldInPacks)).toEqual([true, true, false, false]);
  });

  it("detects unlock gates and stacks grant quantities", () => {
    const rows = [
      { type: "unlock" as const, itemId: "commando" },
      { type: "grant" as const, itemId: "trooper", qty: 2 },
      { type: "grant" as const, itemId: "trooper", qty: 1 },
    ];
    expect(Bonuses.instance.hasUnlock(rows, "commando")).toBe(true);
    expect(Bonuses.instance.hasUnlock(rows, "trooper")).toBe(false);
    expect(Bonuses.instance.grantedQty(rows, "trooper")).toBe(3);
    expect(Bonuses.instance.grantedQty(rows, "luke")).toBe(0);
  });

  it("supports optional faction scopes, rejects empty/invalid faction arrays, and filters by faction/match", () => {
    expect(
      PlanetBonusSchema.parse({
        type: "grant",
        itemId: "death",
        qty: 1,
        factions: ["galactic-empire"],
      }),
    ).toEqual({
      type: "grant",
      itemId: "death",
      qty: 1,
      factions: ["galactic-empire"],
    });
    expect(
      PlanetBonusSchema.safeParse({ type: "battle-income", percent: 10, factions: [] }).success,
    ).toBe(false);
    expect(
      PlanetBonusSchema.safeParse({ type: "battle-income", percent: 10, factions: ["Empire"] }).success,
    ).toBe(false);

    const rows = [
      { type: "battle-income" as const, percent: 25 },
      { type: "shipyard" as const, percent: 20, factions: ["galactic-empire"] },
      { type: "grant" as const, itemId: "death", qty: 2, factions: ["galactic-empire"] },
      { type: "unlock" as const, itemId: "commando", factions: ["galactic-republic"] },
    ];

    expect(
      Bonuses.instance.forMatch(rows, { a: "rebel-alliance", b: "galactic-empire" }).length,
    ).toBe(3);
    expect(
      Bonuses.instance.forMatch(rows, { a: "resistance", b: "first-order" }).length,
    ).toBe(1);
    expect(Bonuses.instance.grantedQty(rows, "death", "rebel-alliance")).toBe(0);
    expect(Bonuses.instance.grantedQty(rows, "death", "galactic-empire")).toBe(2);
    expect(Bonuses.instance.hasUnlock(rows, "commando", "rebel-alliance")).toBe(false);
    expect(Bonuses.instance.hasUnlock(rows, "commando", "galactic-republic")).toBe(true);
  });
  it("reads the free flag on an unlock row and rejects it on other rows", () => {
    expect(PlanetBonusSchema.parse({ type: "unlock", itemId: "luke", free: true })).toEqual({ type: "unlock", itemId: "luke", free: true });
    expect(PlanetBonusSchema.parse({ type: "unlock", itemId: "luke" })).toEqual({ type: "unlock", itemId: "luke" });
    expect(PlanetBonusSchema.safeParse({ type: "grant", itemId: "luke", free: true }).success).toBe(false);
  });
});
