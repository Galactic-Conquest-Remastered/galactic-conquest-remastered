// Sun shadow box fitting around hull spheres.
import { describe, expect, it } from "vitest";
import { Frustum, Matrix4, OrthographicCamera, Vector3, Vector4 } from "three";
import { SunShadowFit } from "./SunShadowFit";

const SUN = new Vector3(-0.65, 0.6, -0.2).normalize();

describe("SunShadowFit", () => {
  it("returns null with no hulls", () => {
    expect(SunShadowFit.instance.fit([], 0, SUN, null)).toBeNull();
  });

  it("centers a lone hull and covers its sphere", () => {
    const box = SunShadowFit.instance.fit([new Vector4(3, 1, -2, 0.5)], 1, SUN, null);
    expect(box).not.toBeNull();
    expect(box!.center.distanceTo(new Vector3(3, 1, -2))).toBeLessThan(1e-6);
    expect(box!.half).toBeGreaterThanOrEqual(0.5);
    expect(box!.maxRadius).toBe(0.5);
    expect(box!.far).toBeGreaterThan(box!.lift * 2);
  });

  it("spans every hull in view", () => {
    const spheres = [new Vector4(0, 0, 0, 0.4), new Vector4(6, 0, 0, 0.4)];
    const box = SunShadowFit.instance.fit(spheres, 2, SUN, null)!;
    const x = new Vector3().crossVectors(new Vector3(0, 1, 0), SUN).normalize();
    const spread = Math.abs(new Vector3(6, 0, 0).dot(x));
    expect(box.half * 2).toBeGreaterThanOrEqual(spread + 0.8);
  });

  it("skips hulls outside the camera frustum", () => {
    const cam = new OrthographicCamera(-1, 1, 1, -1, 0.1, 100);
    cam.position.set(0, 10, 0);
    cam.lookAt(0, 0, 0);
    cam.updateMatrixWorld();
    const frustum = new Frustum().setFromProjectionMatrix(
      new Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse),
    );
    const spheres = [new Vector4(0, 0, 0, 0.2), new Vector4(50, 0, 0, 0.2)];
    const box = SunShadowFit.instance.fit(spheres, 2, SUN, frustum)!;
    expect(box.center.distanceTo(new Vector3(0, 0, 0))).toBeLessThan(1e-6);
  });
});
