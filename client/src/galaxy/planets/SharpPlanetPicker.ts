// Chooses the one map planet that gets a sharp bake, and its scale, from how large planets are on screen.
import { MathUtils, Vector3, type Camera, type PerspectiveCamera } from "three";

/** Sharp bake scales, smallest first, with the screen diameter (device px) that turns each on and off. */
const LEVELS = [
  // The half-size map bake starts to stretch near 500 px (its 384 px relief faces first).
  { scale: 1, enterPx: 500, leavePx: 380 },
  // Full size stretches past about 1.27 x 1024 px at the face centers (equal-angle cube faces).
  { scale: 1.5, enterPx: 1200, leavePx: 1000 },
] as const;
// Another planet takes over only when it is clearly larger than the current one.
const SWITCH_RATIO = 1.25;
// A planet whose center is this far past the screen edge, in NDC, counts as off screen.
const SCREEN_MARGIN = 1.2;

const NDC = new Vector3();

/** Diameter in device px of a sphere seen by a perspective camera; 0 when it is behind the camera or off screen. */
export function screenDiameter(camera: Camera, center: Vector3, radius: number, bufferHeight: number): number {
  NDC.copy(center).project(camera);
  if (NDC.z > 1 || Math.abs(NDC.x) > SCREEN_MARGIN || Math.abs(NDC.y) > SCREEN_MARGIN) return 0;
  const dist = camera.position.distanceTo(center);
  if (dist <= radius) return bufferHeight;
  const fov = MathUtils.degToRad((camera as PerspectiveCamera).fov ?? 40);
  return (radius / (dist * Math.tan(fov / 2))) * bufferHeight;
}

/** Shared choice of the sharp planet; every map planet reports its screen size each frame. */
export class SharpPlanetPicker {
  private static _instance: SharpPlanetPicker | undefined;
  private readonly sizes = new Map<string, number>();
  private chosen: string | null = null;
  /** Index into LEVELS for the chosen planet. */
  private level = 0;

  /** Shared picker. */
  static get instance(): SharpPlanetPicker {
    SharpPlanetPicker._instance ??= new SharpPlanetPicker();
    return SharpPlanetPicker._instance;
  }

  /** Records a planet's screen diameter and returns its sharp bake scale, or undefined when it gets none. */
  report(id: string, px: number): number | undefined {
    this.sizes.set(id, px);
    if (this.chosen === id) {
      if (px < LEVELS[0].leavePx) this.chosen = null;
    } else if (px >= LEVELS[0].enterPx) {
      const current = this.chosen === null ? 0 : (this.sizes.get(this.chosen) ?? 0);
      if (px > current * SWITCH_RATIO) {
        this.chosen = id;
        this.level = 0;
      }
    }
    if (this.chosen !== id) return undefined;
    this.level = nextLevel(this.level, px);
    return LEVELS[this.level]!.scale;
  }

  /** Forgets a planet that left the map. */
  remove(id: string): void {
    this.sizes.delete(id);
    if (this.chosen === id) this.chosen = null;
  }
}

// Steps the chosen planet's level up or down one at a time, each with its own on and off size.
function nextLevel(level: number, px: number): number {
  const up = LEVELS[level + 1];
  if (up && px >= up.enterPx) return level + 1;
  if (level > 0 && px < LEVELS[level]!.leavePx) return level - 1;
  return level;
}
