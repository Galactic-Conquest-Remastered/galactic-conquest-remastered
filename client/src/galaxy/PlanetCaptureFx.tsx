// Planet-capture confirmation: a held ring that smoothly lerps from the old owner's color to the new
// owner's, plus two color-matched ripples, playing only once the battle that won the planet has settled.
import { useEffect, useMemo, useRef, type RefObject } from "react";
import { useFrame } from "@react-three/fiber";
import { type Mesh, MeshBasicMaterial } from "three";
import type { TurnFocusTarget } from "./CameraRig";
import { planetById, type GalaxyState } from "./galaxyData";
import { MotionGate } from "./scene/MotionGate.js";
import { ShipLayout } from "./scene/ShipLayout.js";
import { MOTION_MS_PER_CAPTURE } from "../net/wire/playback.js";
import { playConquerSound } from "../ui/sounds";
import {
  OWNER_RING_GEOMETRY,
  labelHex,
  noRaycast,
  siteHeight,
  rawColor,
  RING_LIFT,
  RING_RENDER_ORDER,
  RING_SCALE,
  visualRadius,
} from "./sceneShared";

/** Camera zoom distance while a capture transition plays, beside a standard world; scaled per planet size. */
const CAPTURE_FOCUS_DIST = 20;
const RIPPLE_DELAY = 0.18;
// Same width as a planet's idle owner ring.
const RING = OWNER_RING_GEOMETRY;

/** Eases out so the ripple leaps outward then settles. */
function easeOut(t: number): number {
  return 1 - (1 - t) * (1 - t) * (1 - t);
}

/** Draws the active planet-capture transition; nothing while the gate is not playing one. */
export function PlanetCaptureFx({
  state,
  turnFocusRef,
}: {
  state: GalaxyState;
  turnFocusRef?: RefObject<TurnFocusTarget>;
}) {
  const hold = useRef<Mesh>(null);
  const rippleA = useRef<Mesh>(null);
  const rippleB = useRef<Mesh>(null);
  const materials = useMemo(
    () => [0, 1, 2].map(() => new MeshBasicMaterial({ transparent: true, depthWrite: false })),
    [],
  );

  // Frees the per-instance ring materials on unmount (OWNER_RING_GEOMETRY is shared).
  useEffect(
    () => () => {
      for (const material of materials) material.dispose();
    },
    [materials],
  );
  const soundKey = useRef<string | null>(null);

  useFrame(() => {
    const view = MotionGate.instance.captureActive();
    const parts = [hold.current, rippleA.current, rippleB.current];
    const planet = view ? planetById(state, view.action.planetId) : undefined;
    // Conquer sound: once per capture, offset to the transition's own timeline.
    if (!view) soundKey.current = null;
    else {
      const key = `${view.action.planetId}:${view.action.seq}`;
      if (soundKey.current !== key) {
        soundKey.current = key;
        playConquerSound((view.t * MOTION_MS_PER_CAPTURE) / 1000);
      }
    }
    if (!view || !planet) {
      for (const part of parts) if (part) part.visible = false;
      return;
    }
    if (turnFocusRef) {
      const dist = ShipLayout.instance.focusDistance(CAPTURE_FOCUS_DIST, ShipLayout.instance.shipLength(planet));
      turnFocusRef.current = { active: true, x: planet.x, z: planet.z, dist, fast: false };
    }
    const base = visualRadius(planet) * RING_SCALE;
    const fromSide = view.action.fromSide ?? "a";
    const fromColor = rawColor(
      labelHex(view.action.fromSide, state.factions[fromSide]?.id, state.factions[fromSide === "a" ? "b" : "a"]?.id),
    );
    const toSide = view.action.toSide;
    const toColor = rawColor(
      labelHex(toSide, state.factions[toSide].id, state.factions[toSide === "a" ? "b" : "a"].id),
    );
    const t = view.t;
    const blend = fromColor.clone().lerp(toColor, easeOut(t));

    if (hold.current) {
      hold.current.visible = true;
      hold.current.position.set(planet.x, siteHeight(planet) + RING_LIFT + 0.01, planet.z);
      // Pulses once at the start, then settles to a steady ring for the rest of the transition.
      const pulse = 1.18 - 0.18 * easeOut(Math.min(1, t * 3));
      hold.current.scale.setScalar(base * pulse);
      materials[0]!.color.copy(blend);
      materials[0]!.opacity = 0.85 - 0.25 * t;
    }
    const ripple = (mesh: Mesh | null, material: MeshBasicMaterial, delay: number) => {
      if (!mesh) return;
      const u = Math.max(0, Math.min(1, (t - delay) / (1 - delay)));
      mesh.visible = u > 0 && u < 1;
      mesh.position.set(planet.x, siteHeight(planet) + RING_LIFT + 0.01, planet.z);
      mesh.scale.setScalar(base * (1 + 0.9 * easeOut(u)));
      material.color.copy(toColor);
      material.opacity = 0.6 * (1 - u);
    };
    ripple(rippleA.current, materials[1]!, 0);
    ripple(rippleB.current, materials[2]!, RIPPLE_DELAY);
  });

  return (
    <>
      <mesh ref={hold} geometry={RING} material={materials[0]} renderOrder={RING_RENDER_ORDER + 1} raycast={noRaycast} visible={false} />
      <mesh ref={rippleA} geometry={RING} material={materials[1]} renderOrder={RING_RENDER_ORDER + 1} raycast={noRaycast} visible={false} />
      <mesh ref={rippleB} geometry={RING} material={materials[2]} renderOrder={RING_RENDER_ORDER + 1} raycast={noRaycast} visible={false} />
    </>
  );
}
