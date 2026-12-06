// Chooses the one map planet that gets a sharp bake: the largest on screen, with a gap between the on and off sizes.
import { MathUtils, Vector3, type Camera, type PerspectiveCamera } from "three";

// Diameter on screen, in device px, at which the half-size map bake starts to stretch (its 384px relief faces first).
const ENTER_PX = 500;
// Smaller than ENTER_PX so a planet at the edge does not flip back and forth.
const LEAVE_PX = 380;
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

  /** Shared picker. */
  static get instance(): SharpPlanetPicker {
    SharpPlanetPicker._instance ??= new SharpPlanetPicker();
    return SharpPlanetPicker._instance;
  }

  /** Records a planet's screen diameter and returns whether it is the sharp planet now. */
  report(id: string, px: number): boolean {
    this.sizes.set(id, px);
    if (this.chosen === id) {
      if (px < LEAVE_PX) this.chosen = null;
    } else if (px >= ENTER_PX) {
      const current = this.chosen === null ? 0 : (this.sizes.get(this.chosen) ?? 0);
      if (px > current * SWITCH_RATIO) this.chosen = id;
    }
    return this.chosen === id;
  }

  /** Forgets a planet that left the map. */
  remove(id: string): void {
    this.sizes.delete(id);
    if (this.chosen === id) this.chosen = null;
  }
}
