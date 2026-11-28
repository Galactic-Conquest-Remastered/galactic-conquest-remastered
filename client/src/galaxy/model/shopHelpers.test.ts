// Unit tests for pure upgrade progression helper.
import { describe, expect, it } from "vitest";
import { nextTier } from "./shopHelpers.js";
import type { TieredUpgradeView } from "./types.js";

/** Minimal tiered upgrade fixture. */
function upgrade(ownedIndex: number): TieredUpgradeView {
  return {
    id: "gun-tier",
    name: "Gun tier",
    category: "upgrades",
    ownedIndex,
    tiers: [
      { label: "0", price: 0 },
      { label: "I", price: 200 },
      { label: "II", price: 400 },
    ],
    votes: 0,
    myVote: false,
    boughtThisRound: 0,
    finished: false,
    boughtSpendThisRound: 0,
  };
}

describe("shopHelpers", () => {
  it("returns next tier while below max and null at max", () => {
    expect(nextTier(upgrade(0))).toEqual({ label: "I", price: 200 });
    expect(nextTier(upgrade(1))).toEqual({ label: "II", price: 400 });
    expect(nextTier(upgrade(2))).toBeNull();
  });
});
