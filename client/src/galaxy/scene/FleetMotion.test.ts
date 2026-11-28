// Unit tests for fleet world sampling.
import { describe, expect, it } from "vitest";
import type { GalaxyPlanetView } from "../model/types.js";
import { FleetMotion } from "./FleetMotion.js";

describe("FleetMotion", () => {
  it("samples a planet's layout position", () => {
    const planet = { x: 10, z: 4, y: 1 } as GalaxyPlanetView;
    expect(FleetMotion.instance.sampleAt(planet)).toEqual({ x: 10, z: 4, y: 1 });
  });
});
