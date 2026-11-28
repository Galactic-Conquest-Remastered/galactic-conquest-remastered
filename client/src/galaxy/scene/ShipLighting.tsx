// Hull lighting for the map: space probe fill, the map sun as a shadow-casting key, and a cool rim.
import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Frustum, Matrix4, Object3D, Vector3, type DirectionalLight } from "three";
import { SUN_DIR } from "../sceneShared";
import { ShipShadows } from "./ShipShadows";
import { SpaceEnvironment } from "./SpaceEnvironment";
import { SunShadowFit } from "./SunShadowFit";

const SHADOW_MAP_SIZE = 2048;
const RIM_DIR = new Vector3(0.6, 0.35, -0.75).normalize().multiplyScalar(30);
const PENUMBRA = 0.09;
const _frustum = new Frustum();
const _viewProj = new Matrix4();

/** Lights only the PBR hulls; planets shade themselves and read the sun shadow from `ShipShadows`. */
export function ShipLighting() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const sun = useRef<DirectionalLight>(null);
  const target = useMemo(() => new Object3D(), []);

  useEffect(() => {
    const env = SpaceEnvironment.build(gl, SUN_DIR);
    const prev = scene.environment;
    scene.environment = env;
    return () => {
      scene.environment = prev;
      env.dispose();
    };
  }, [gl, scene]);

  useEffect(() => {
    const light = sun.current;
    if (!light) return;
    light.target = target;
    light.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    light.shadow.bias = -0.0004;
    light.shadow.normalBias = 0.004;
    light.shadow.radius = 2;
    ShipShadows.instance.sunMatrix.value = light.shadow.matrix;
    return () => {
      ShipShadows.instance.sunOn.value = 0;
      ShipShadows.instance.sunMap.value = ShipShadows.instance.emptySunMap;
    };
  }, [target]);

  // Runs after the fleets write their hulls and before the post stack renders.
  useFrame(() => {
    const light = sun.current;
    if (!light) return;
    const shadows = ShipShadows.instance;
    _viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    _frustum.setFromProjectionMatrix(_viewProj);
    const box = SunShadowFit.instance.fit(shadows.data.value, shadows.count.value, SUN_DIR, _frustum);
    if (!box) {
      shadows.sunOn.value = 0;
      return;
    }
    target.position.copy(box.center);
    target.updateMatrixWorld();
    light.position.copy(box.center).addScaledVector(SUN_DIR, box.lift);
    const cam = light.shadow.camera;
    cam.left = -box.half;
    cam.right = box.half;
    cam.top = box.half;
    cam.bottom = -box.half;
    cam.near = 0.05;
    cam.far = box.far;
    cam.updateProjectionMatrix();
    const depth = light.shadow.map?.depthTexture ?? null;
    shadows.sunMap.value = depth ?? shadows.emptySunMap;
    shadows.sunOn.value = depth ? 1 : 0;
    shadows.sunSoft.value = (box.maxRadius * PENUMBRA) / (box.half * 2);  }, 0.5);

  return (
    <>
      <ambientLight intensity={0.25} />
      <directionalLight ref={sun} color="#fff4e6" intensity={4} castShadow />
      <directionalLight position={RIM_DIR} color="#9fbcff" intensity={1.6} />
    </>
  );
}
