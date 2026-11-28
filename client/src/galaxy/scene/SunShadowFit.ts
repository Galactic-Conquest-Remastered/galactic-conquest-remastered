// Fits the sun's orthographic shadow box around the hulls the camera can see.
import { Sphere, Vector3, type Frustum, type Vector4 } from "three";

/** Shadow box in the light's lookAt frame (x = up × sun, y = sun × x). */
export type SunShadowBox = {
  /** World point the light aims at. */
  center: Vector3;
  /** Half side of the square box, world units. */
  half: number;
  /** Light distance back from the center along the sun direction. */
  lift: number;
  /** Far plane: covers the hulls plus the planet surfaces under them. */
  far: number;
  /** Largest hull radius in the box. */
  maxRadius: number;
};

const RECEIVER_DEPTH = 8;
const CULL_GROW = 3;
const UP = new Vector3(0, 1, 0);

/** Shared fitter for the map sun. */
export class SunShadowFit {
  private static _instance: SunShadowFit | undefined;
  private readonly x = new Vector3();
  private readonly y = new Vector3();
  private readonly p = new Vector3();
  private readonly sphere = new Sphere();
  private readonly box: SunShadowBox = { center: new Vector3(), half: 1, lift: 1, far: 1, maxRadius: 0 };

  private constructor() {}

  /** Shared instance. */
  static get instance(): SunShadowFit {
    SunShadowFit._instance ??= new SunShadowFit();
    return SunShadowFit._instance;
  }

  /** Square box around the hull spheres in view (all of them without a frustum), or null when none is. */
  fit(spheres: readonly Vector4[], count: number, sunDir: Vector3, frustum: Frustum | null): SunShadowBox | null {
    const z = sunDir;
    this.x.crossVectors(UP, z).normalize();
    this.y.crossVectors(z, this.x);
    let minU = Infinity;
    let maxU = -Infinity;
    let minV = Infinity;
    let maxV = -Infinity;
    let minW = Infinity;
    let maxW = -Infinity;
    let maxR = 0;
    let seen = 0;
    for (let i = 0; i < count; i++) {
      const s = spheres[i];
      this.p.set(s.x, s.y, s.z);
      if (frustum) {
        this.sphere.set(this.p, s.w * CULL_GROW);
        if (!frustum.intersectsSphere(this.sphere)) continue;
      }
      const u = this.p.dot(this.x);
      const v = this.p.dot(this.y);
      const w = this.p.dot(z);
      minU = Math.min(minU, u - s.w);
      maxU = Math.max(maxU, u + s.w);
      minV = Math.min(minV, v - s.w);
      maxV = Math.max(maxV, v + s.w);
      minW = Math.min(minW, w - s.w);
      maxW = Math.max(maxW, w + s.w);
      maxR = Math.max(maxR, s.w);
      seen += 1;
    }
    if (seen === 0) return null;
    const midU = (minU + maxU) / 2;
    const midV = (minV + maxV) / 2;
    const midW = (minW + maxW) / 2;
    const box = this.box;
    box.center.copy(this.x).multiplyScalar(midU).addScaledVector(this.y, midV).addScaledVector(z, midW);
    box.half = Math.max(maxU - minU, maxV - minV) * 0.5 * 1.08;
    box.lift = (maxW - minW) / 2 + 1;
    box.far = box.lift * 2 + RECEIVER_DEPTH;
    box.maxRadius = maxR;
    return box;
  }
}
