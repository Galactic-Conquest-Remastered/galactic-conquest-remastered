// Unit tests for layout-derived camera bounds.
import { describe, expect, it } from "vitest";
import { GalaxySceneBounds } from "./GalaxySceneBounds.js";
import type { GalaxyPlanetView } from "../model/types.js";

function planet(x: number, z: number): GalaxyPlanetView {
  return {
    id: `p-${x}-${z}`,
    name: "Test",
    owner: "a",
    capturable: true,
    look: "rock",
    x,
    z,
    y: 0,
    radius: 1,
    battleReward: 0,
    bonuses: [],
    attackWinReward: 0,
    attackLossReward: 0,
    conquerReward: 0,
    blurb: "",
    isCapital: false,
    contested: false,
    inBattle: false,
    fleetsPresent: [],
  };
}

describe("GalaxySceneBounds", () => {
  it("expands network bounds with margin", () => {
    const net = GalaxySceneBounds.instance.networkBounds([
      planet(0, 0),
      planet(10, -4),
    ]);
    expect(net.minX).toBeLessThan(0);
    expect(net.maxX).toBeGreaterThan(10);
    expect(net.minZ).toBeLessThan(-4);
  });

  it("pan reach scales with network span", () => {
    const small = GalaxySceneBounds.instance.networkBounds([planet(0, 0)]);
    const wide = GalaxySceneBounds.instance.networkBounds([
      planet(0, 0),
      planet(30, 0),
    ]);
    expect(GalaxySceneBounds.instance.panReach(wide)).toBeGreaterThan(
      GalaxySceneBounds.instance.panReach(small),
    );
  });
});
