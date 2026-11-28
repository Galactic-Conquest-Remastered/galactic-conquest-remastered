// Derives camera pan limits from mapped planet layout.
import type { MapBounds } from "../CameraRig.js";
import type { GalaxyPlanetView } from "../model/types.js";

const BOUNDS_MARGIN = 4;

/** Computes map extents and pan reach from planet positions. */
export class GalaxySceneBounds {
  private static _instance: GalaxySceneBounds | undefined;

  private constructor() {}

  /** Shared bounds helper for the galaxy canvas. */
  static get instance(): GalaxySceneBounds {
    GalaxySceneBounds._instance ??= new GalaxySceneBounds();
    return GalaxySceneBounds._instance;
  }

  /** Axis-aligned extents of the planet network with margin. */
  networkBounds(planets: GalaxyPlanetView[]): MapBounds {
    if (planets.length === 0) {
      return { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
    }
    const xs = planets.map((p) => p.x);
    const zs = planets.map((p) => p.z);
    return {
      minX: Math.min(...xs) - BOUNDS_MARGIN,
      maxX: Math.max(...xs) + BOUNDS_MARGIN,
      minZ: Math.min(...zs) - BOUNDS_MARGIN,
      maxZ: Math.max(...zs) + BOUNDS_MARGIN,
    };
  }

  /** Pan limit reach from network size (replaces fixed galactic radius). */
  panReach(network: MapBounds): number {
    const span = Math.max(
      network.maxX - network.minX,
      network.maxZ - network.minZ,
    );
    return span * 0.6 + 2;
  }

  /** Clamps camera pan to a square around the galactic center. */
  panBounds(network: MapBounds, cx: number, cz: number): MapBounds {
    const reach = this.panReach(network);
    return {
      minX: Math.min(network.minX, cx - reach),
      maxX: Math.max(network.maxX, cx + reach),
      minZ: Math.min(network.minZ, cz - reach),
      maxZ: Math.max(network.maxZ, cz + reach),
    };
  }
}
