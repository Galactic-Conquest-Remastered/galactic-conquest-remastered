// ShipShadows stores a capped list of world hull spheres.
import { describe, expect, it } from "vitest";
import { SHIP_SHADOW_MAX, ShipShadows } from "./ShipShadows.js";

describe("ShipShadows", () => {
  it("clears and caps the hull list", () => {
    const shadows = ShipShadows.instance;
    shadows.clear();
    expect(shadows.count.value).toBe(0);
    shadows.add(1, 2, 3, 0.5);
    expect(shadows.count.value).toBe(1);
    expect(shadows.data.value[0].toArray()).toEqual([1, 2, 3, 0.5]);
    shadows.clear();
    expect(shadows.count.value).toBe(0);
    for (let i = 0; i < SHIP_SHADOW_MAX + 4; i++) shadows.add(i, 0, 0, 1);
    expect(shadows.count.value).toBe(SHIP_SHADOW_MAX);
    shadows.clear();
  });
});
