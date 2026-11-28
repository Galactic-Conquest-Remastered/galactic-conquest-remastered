// Space around the galaxy plane: deep far field and a parallax gas sheet below the disk.
import { useEffect, useMemo } from "react";
import {
  AdditiveBlending,
  PlaneGeometry,
  ShaderMaterial,
  Vector2,
} from "three";
import { FAR_FRAG, FAR_VERT, NEBULA_FRAG, NEBULA_VERT } from "./shaders/deepSpace";
import { noRaycast } from "./sceneShared";

// Depth of the far field under the map plane; deep enough that it drifts slowly, close enough to clearly move.
const FAR_DEPTH = 350;
// Keeps the far sheet inside the camera far plane.
const FAR_MAX_HALF = 3000;

/** Render orders for the backdrop stack; everything stays below lanes (1) and rings. */
export const BACKDROP_ORDER = { sky: -7, stars: -6, nebula: -5, galaxy: -3 } as const;

// Gas sheet at real depth under the disk, so panning shows true parallax. One sheet: a second near one was nearly invisible and cost a full-screen noise pass.
const NEBULA_SHEETS = [
  { depth: 26, scale: 1.9, seed: [-11.4, 2.9], intensity: 0.03 },
] as const;

// Deep world-anchored far field: it moves slower than the map when panning, so it reads as very far, never screen-pinned.
function FarField({ cx, cz, maxDist }: { cx: number; cz: number; maxDist: number }) {
  const half = Math.min(FAR_MAX_HALF, (FAR_DEPTH + maxDist) * 4);
  const geometry = useMemo(() => new PlaneGeometry(half * 2, half * 2).rotateX(-Math.PI / 2), [half]);
  const material = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: FAR_VERT,
        fragmentShader: FAR_FRAG,
        uniforms: { uExposure: { value: 1 } },
        blending: AdditiveBlending,
        transparent: true,
        depthWrite: false,
      }),
    [],
  );
  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);
  return (
    <mesh
      geometry={geometry}
      material={material}
      position={[cx, -FAR_DEPTH, cz]}
      renderOrder={BACKDROP_ORDER.sky}
      frustumCulled={false}
      raycast={noRaycast}
    />
  );
}

// One world-anchored gas sheet below the galaxy plane.
function NebulaSheet({
  cx,
  cz,
  radius,
  depth,
  scale,
  seed,
  intensity,
}: {
  cx: number;
  cz: number;
  radius: number;
  depth: number;
  scale: number;
  seed: readonly [number, number];
  intensity: number;
}) {
  const size = radius * 3.2;
  const geometry = useMemo(() => new PlaneGeometry(size, size).rotateX(-Math.PI / 2), [size]);
  const material = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: NEBULA_VERT,
        fragmentShader: NEBULA_FRAG,
        uniforms: {
          uCenter: { value: new Vector2(cx, cz) },
          uRadius: { value: radius },
          uScale: { value: scale * (radius / 99) },
          uSeed: { value: new Vector2(seed[0], seed[1]) },
          uIntensity: { value: intensity },
        },
        blending: AdditiveBlending,
        transparent: true,
        depthWrite: false,
      }),
    [cx, cz, radius, scale, seed, intensity],
  );
  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );
  return (
    <mesh
      geometry={geometry}
      material={material}
      position={[cx, -depth, cz]}
      renderOrder={BACKDROP_ORDER.nebula}
      frustumCulled={false}
      raycast={noRaycast}
    />
  );
}

// Everything behind the galaxy plane that is not the disk itself.
export function DeepSpace({ cx, cz, radius, maxDist }: { cx: number; cz: number; radius: number; maxDist: number }) {
  return (
    <>
      <FarField cx={cx} cz={cz} maxDist={maxDist} />
      {NEBULA_SHEETS.map((s) => (
        <NebulaSheet key={s.depth} cx={cx} cz={cz} radius={radius} {...s} />
      ))}
    </>
  );
}
