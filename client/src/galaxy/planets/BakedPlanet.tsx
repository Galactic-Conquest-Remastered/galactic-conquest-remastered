// Baked-cubemap planet body: lit surface plus the atmosphere halo shell, in planet units.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useFrame, useThree, type ThreeEvent } from "@react-three/fiber";
import { SphereGeometry } from "three";
import type { PlanetTuning } from "../model/types.js";
import { cameraZoom, noRaycast } from "../sceneShared";
import { BakePacer } from "./BakePacer";
import { BakeQueue } from "./BakeQueue";
import { BakeReadiness } from "./BakeReadiness";
import { PlanetBaker, type PlanetBake } from "./PlanetBaker";
import type { PlanetRecipe } from "./PlanetRecipe";
import { createPlanetMaterials } from "./planetShaders";
import { SharpBlend } from "./SharpBlend";

const SURFACE_GEOMETRY = new SphereGeometry(1, 160, 96);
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
  /** When set, a bake at this larger scale is drawn over a few frames and faded in over the bake on screen. */
  sharpScale?: number;
  /** Lab-only: 1 albedo, 2 clouds, 3 normals, 4 water mask. */
  debugLayer?: number;
  /** High fidelity planets setting: draws the per-frame multiple-scattering haze. Default on. */
  highFidelity?: boolean;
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
  highFidelity = true,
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
  const relief = tuning?.relief;
  const erosionColor = tuning?.erosionColor;
  const terrain = useMemo(() => ({ relief, erosionColor }), [relief, erosionColor]);
  // The first bake is drawn a few passes per frame through BakeQueue; once a bake has been on screen, a re-bake
  // (an editor slider, a new seed) is drawn at once so edits show without a gap.
  const shown = useRef(false);
  useLayoutEffect(() => {
    if (!ready) return;
    if (shown.current) {
      const next = PlanetBaker.instance.acquire(gl, recipe, seed, bakeScale, terrain);
      setBake(next);
      return () => {
        PlanetBaker.instance.release(next);
        setBake(null);
      };
    }
    const next = PlanetBaker.instance.acquireGradual(gl, recipe, seed, bakeScale, terrain);
    const cancel = BakeQueue.instance.add(gl, next, () => {
      shown.current = true;
      setBake(next);
    });
    return () => {
      cancel();
      PlanetBaker.instance.release(next);
      setBake(null);
    };
  }, [gl, recipe, ready, generation, seed, bakeScale, terrain]);

  const blend = useMemo(
    () => (bake ? new SharpBlend(gl, recipe, seed, terrain, bake) : null),
    [gl, recipe, seed, terrain, bake],
  );
  useEffect(() => () => blend?.dispose(), [blend]);

  const materials = useMemo(
    () => (bake ? createPlanetMaterials(gl, recipe, bake, { debugLayer, tuning, highFidelity }) : null),
    [gl, recipe, bake, debugLayer, highFidelity, tuning?.clouds, tuning?.lights],
  );
  useEffect(
    () => () => {
      materials?.surface.dispose();
      materials?.halo.dispose();
    },
    [materials],
  );
  // Holds the scene's reveal while this planet has nothing to draw; a layout effect, so it counts before any frame.
  useLayoutEffect(() => (materials ? undefined : BakeReadiness.instance.hold(gl)), [gl, materials]);

  // Pumps the first-bake queue, then draws a wanted sharp bake a face at a time and crossfades the surface to it.
  useFrame((state) => {
    BakeQueue.instance.pump(gl, state.clock.elapsedTime);
    BakePacer.instance.tick(state.clock.elapsedTime * 1000);
    if (!materials || !blend) return;
    blend.want(sharpScale !== undefined && sharpScale > bakeScale ? sharpScale : undefined);
    blend.frame(materials, cameraZoom.moving);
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
