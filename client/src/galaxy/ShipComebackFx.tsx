// Comeback-bonus confirmation on a ship: the planet-capture ring (a held pulse plus two ripples) in the side's color.
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { type Mesh, MeshBasicMaterial } from "three";
import type { GalaxyState, Side } from "./galaxyData";
import { MotionGate } from "./scene/MotionGate.js";
import { OWNER_RING_GEOMETRY, RING_RENDER_ORDER, labelHex, noRaycast, rawColor } from "./sceneShared";

/** Share of the beat spent on the camera pan before the rings start. */
const RINGS_START = 0.2;
const RIPPLE_DELAY = 0.18;
/** Held ring radius per unit of hull length. */
const RING_PER_LENGTH = 0.6;

/** Where the comeback ship sits this frame, written by the fleet layer while its comeback beat plays. */
export const shipComebackAnchor = { key: "", x: 0, y: 0, z: 0, length: 1 };

/** Records the comeback ship's resting spot for the rings to center on. */
export function placeComebackAnchor(side: Side, id: string, at: { x: number; y: number; z: number; length: number }): void {
  shipComebackAnchor.key = `${side}:${id}`;
  shipComebackAnchor.x = at.x;
  shipComebackAnchor.y = at.y;
  shipComebackAnchor.z = at.z;
  shipComebackAnchor.length = at.length;
}

/** Eases out so a ripple leaps outward then settles. */
function easeOut(t: number): number {
  return 1 - (1 - t) * (1 - t) * (1 - t);
}

/** Draws the rings around a ship while its comeback beat plays; nothing otherwise. */
export function ShipComebackFx({ state }: { state: GalaxyState }) {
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

  useFrame(() => {
    const view = MotionGate.instance.purchaseActive();
    const parts = [hold.current, rippleA.current, rippleB.current];
    const action = view?.action.comeback ? view.action : null;
    const anchor = shipComebackAnchor;
    const t = view ? (view.t - RINGS_START) / (1 - RINGS_START) : -1;
    if (!action || anchor.key !== `${action.side}:${action.id}` || t <= 0 || t >= 1) {
      for (const part of parts) if (part) part.visible = false;
      return;
    }
    const color = rawColor(
      labelHex(action.side, state.factions[action.side]?.id, state.factions[action.side === "a" ? "b" : "a"]?.id),
    );
    const base = anchor.length * RING_PER_LENGTH;

    if (hold.current) {
      hold.current.visible = true;
      hold.current.position.set(anchor.x, anchor.y, anchor.z);
      // Pulses once at the start, then holds while it fades.
      hold.current.scale.setScalar(base * (1.18 - 0.18 * easeOut(Math.min(1, t * 3))));
      materials[0]!.color.copy(color);
      materials[0]!.opacity = 0.85 * (1 - t * t);
    }
    const ripple = (mesh: Mesh | null, material: MeshBasicMaterial, delay: number) => {
      if (!mesh) return;
      const u = Math.max(0, Math.min(1, (t - delay) / (1 - delay)));
      mesh.visible = u > 0 && u < 1;
      mesh.position.set(anchor.x, anchor.y, anchor.z);
      mesh.scale.setScalar(base * (1 + 0.9 * easeOut(u)));
      material.color.copy(color);
      material.opacity = 0.6 * (1 - u);
    };
    ripple(rippleA.current, materials[1]!, 0);
    ripple(rippleB.current, materials[2]!, RIPPLE_DELAY);
  });

  return (
    <>
      <mesh ref={hold} geometry={OWNER_RING_GEOMETRY} material={materials[0]} renderOrder={RING_RENDER_ORDER + 1} raycast={noRaycast} visible={false} />
      <mesh ref={rippleA} geometry={OWNER_RING_GEOMETRY} material={materials[1]} renderOrder={RING_RENDER_ORDER + 1} raycast={noRaycast} visible={false} />
      <mesh ref={rippleB} geometry={OWNER_RING_GEOMETRY} material={materials[2]} renderOrder={RING_RENDER_ORDER + 1} raycast={noRaycast} visible={false} />
    </>
  );
}
