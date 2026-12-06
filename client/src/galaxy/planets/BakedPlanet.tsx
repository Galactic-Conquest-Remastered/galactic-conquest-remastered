// Baked-cubemap planet body: lit surface plus the atmosphere halo shell, in planet units.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { SphereGeometry } from "three";
import type { PlanetTuning } from "../model/types.js";
import { noRaycast } from "../sceneShared";
import { PlanetBaker, type PlanetBake } from "./PlanetBaker";
import type { PlanetRecipe } from "./PlanetRecipe";
import { createPlanetMaterials, type PlanetMaterials } from "./planetShaders";

const SURFACE_GEOMETRY = new SphereGeometry(1, 160, 96);
// Sharp bake faces drawn per frame: 18 faces over 18 frames, so no frame pays the whole bake.
const SHARP_FACES_PER_FRAME = 1;
// Crossfade from the base bake to the finished sharp bake.
const SHARP_FADE_MS = 350;
const HALO_GEOMETRIES = new Map<number, SphereGeometry>();

// Shared halo sphere at the atmosphere's outer radius.
function haloGeometry(top: number): SphereGeometry {
  let geometry = HALO_GEOMETRIES.get(top);
  if (!geometry) {
    geometry = new SphereGeometry(top, 96, 64);
    HALO_GEOMETRIES.set(top, geometry);
  }
  return geometry;
}

type BakedPlanetProps = {
  recipe: PlanetRecipe;
  seed: number;
  tuning?: PlanetTuning;
  /** Sideways axial tilt, radians. */
  roll?: number;
  /** Bake texture scale; the map uses less than the lab since planets are small on screen. */
  bakeScale?: number;
  /** When set, a bake at this larger scale is drawn over a few frames and faded in over the base bake. */
  sharpScale?: number;
  /** Lab-only: 1 albedo, 2 clouds, 3 normals, 4 water mask. */
  debugLayer?: number;
  onPointerOver?: (e: ThreeEvent<PointerEvent>) => void;
  onPointerOut?: (e: ThreeEvent<PointerEvent>) => void;
  onClick?: (e: ThreeEvent<MouseEvent>) => void;
  /** Extra meshes that share the planet's tilted frame, such as rings. */
  children?: ReactNode;
  /** Drawn while the recipe's bake shaders compile in the background. */
  fallback?: ReactNode;
};

// Renders one baked planet; bakes on first mount and shares textures by seed.
export function BakedPlanet({
  recipe,
  seed,
  tuning,
  roll = 0,
  bakeScale = 1,
  sharpScale,
  debugLayer = 0,
  onPointerOver,
  onPointerOut,
  onClick,
  children,
  fallback = null,
}: BakedPlanetProps) {
  const gl = useThree((s) => s.gl);
  // Bumps when the WebGL context is restored: the old cubemaps are blank, so compile and bake again.
  const generation = useSyncExternalStore(PlanetBaker.instance.subscribe, () => PlanetBaker.instance.generation(gl));
  const [compiled, setCompiled] = useState<{ recipe: PlanetRecipe; generation: number } | null>(null);
  const [bake, setBake] = useState<PlanetBake | null>(null);

  useEffect(() => {
    let alive = true;
    void PlanetBaker.instance.prepare(gl, recipe).then(() => {
      if (alive) setCompiled({ recipe, generation });
    });
    return () => {
      alive = false;
    };
  }, [gl, recipe, generation]);

  const ready = compiled?.recipe === recipe && compiled.generation === generation;
  useLayoutEffect(() => {
    if (!ready) return;
    const next = PlanetBaker.instance.acquire(gl, recipe, seed, bakeScale, tuning?.relief);
    setBake(next);
    return () => {
      PlanetBaker.instance.release(next);
      setBake(null);
    };
  }, [gl, recipe, ready, generation, seed, bakeScale, tuning?.relief]);

  const [sharp, setSharp] = useState<PlanetBake | null>(null);
  // When the sharp bake finished drawing; null while it is still drawing or absent.
  const sharpDoneAt = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!ready || sharpScale === undefined || sharpScale <= bakeScale) return;
    const next = PlanetBaker.instance.acquireGradual(gl, recipe, seed, sharpScale, tuning?.relief);
    sharpDoneAt.current = null;
    setSharp(next);
    return () => {
      PlanetBaker.instance.release(next);
      setSharp(null);
    };
  }, [gl, recipe, ready, generation, seed, bakeScale, sharpScale, tuning?.relief]);

  const materials = useMemo(
    () => (bake ? createPlanetMaterials(recipe, bake, debugLayer, tuning) : null),
    [recipe, bake, debugLayer, tuning?.clouds, tuning?.lights],
  );
  useEffect(
    () => () => {
      materials?.surface.dispose();
      materials?.halo.dispose();
    },
    [materials],
  );

  // Draws the sharp bake a face at a time, then crossfades the surface from the base bake to it.
  useFrame(() => {
    if (!materials || !bake) return;
    if (!sharp) {
      showBakes(materials, bake, bake, 0);
      return;
    }
    if (sharpDoneAt.current === null) {
      if (!PlanetBaker.instance.advance(sharp, SHARP_FACES_PER_FRAME)) {
        showBakes(materials, bake, bake, 0);
        return;
      }
      sharpDoneAt.current = performance.now();
    }
    const t = Math.min((performance.now() - sharpDoneAt.current) / SHARP_FADE_MS, 1);
    if (t >= 1) showBakes(materials, sharp, sharp, 0);
    else showBakes(materials, bake, sharp, t * t * (3 - 2 * t));
  });

  if (!materials) return <>{fallback}</>;
  const tilt = tuning?.tilt ?? recipe.axisTilt;
  return (
    <group rotation={[-tilt, 0, roll]}>
      <mesh
        geometry={SURFACE_GEOMETRY}
        material={materials.surface}
        rotation-y={seed * Math.PI * 2}
        onPointerOver={onPointerOver}
        onPointerOut={onPointerOut}
        onClick={onClick}
      />
      <mesh geometry={haloGeometry(recipe.atmosphere.top)} material={materials.halo} raycast={noRaycast} />
      {children}
    </group>
  );
}

// Points the surface at a base bake and a sharp bake, mixed by `mix` (0 reads only the base).
function showBakes(materials: PlanetMaterials, base: PlanetBake, sharp: PlanetBake, mix: number): void {
  const u = materials.surface.uniforms;
  u.uAlbedo!.value = base.albedo;
  u.uRelief!.value = base.relief;
  u.uClouds!.value = base.clouds;
  u.uAlbedoSharp!.value = sharp.albedo;
  u.uReliefSharp!.value = sharp.relief;
  u.uCloudsSharp!.value = sharp.clouds;
  u.uSharpMix!.value = mix;
}
