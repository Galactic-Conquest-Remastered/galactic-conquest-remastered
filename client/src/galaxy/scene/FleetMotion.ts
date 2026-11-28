// World samples for fleet ship positions at a planet.
import type { GalaxyPlanetView } from "../model/types.js";

export type FleetMotionSample = {
  x: number;
  z: number;
  y: number;
};

/** Planet-to-world sampling for the 3D scene; move playback lives in `HyperspaceJump`. */
export class FleetMotion {
  private static _instance: FleetMotion | undefined;

  private constructor() {}

  /** Shared fleet motion helper. */
  static get instance(): FleetMotion {
    FleetMotion._instance ??= new FleetMotion();
    return FleetMotion._instance;
  }

  /** World sample at a planet's layout position. */
  sampleAt(planet: GalaxyPlanetView): FleetMotionSample {
    return { x: planet.x, z: planet.z, y: planet.y };
  }
}
