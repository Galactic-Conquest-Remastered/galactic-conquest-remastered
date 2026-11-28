// Checks that the galaxy disk (and with it the max zoom-out) grows with the planet network.
import { describe, expect, it } from "vitest";
import { GALAXY_RADIUS, galaxyRadiusFor } from "./GalaxyBackdrop";

describe("galaxyRadiusFor", () => {
  it("keeps the classic radius for a small network", () => {
    expect(galaxyRadiusFor([{ x: 10, z: -20 }, { x: -30, z: 5 }], 0, 0)).toBe(GALAXY_RADIUS);
  });

  it("grows so the farthest planet stays inside the visible disk", () => {
    const radius = galaxyRadiusFor([{ x: 300, z: 0 }, { x: 0, z: -50 }], 0, 0);
    expect(radius).toBeGreaterThan(GALAXY_RADIUS);
    expect(300 / (radius * 2)).toBeLessThanOrEqual(0.42 + 1e-9);
  });
});
