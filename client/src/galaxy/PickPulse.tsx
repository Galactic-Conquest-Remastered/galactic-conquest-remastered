// One-shot confirm burst on a planet just picked as a move destination: a held amber ring plus two ripples.
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { type Group, type Mesh, MeshBasicMaterial } from "three";
import type { Planet } from "./galaxyData";
import { OWNER_RING_GEOMETRY, RING_LIFT, RING_RENDER_ORDER, RING_SCALE, noRaycast, planetLift, visualRadius } from "./sceneShared";

const LIFE = 0.9;
const RIPPLE_DELAY = 0.16;
// Same width as a planet's idle owner ring.
const RING = OWNER_RING_GEOMETRY;

type PickPulseProps = {
  planet?: Planet;
  /** Changes on every pick so the burst restarts, even on the same planet. */
  seq: number;
};

// Eases out so the ripple leaps outward then settles.
const easeOut = (t: number) => 1 - (1 - t) * (1 - t) * (1 - t);

export function PickPulse({ planet, seq }: PickPulseProps) {
  const group = useRef<Group>(null);
  const hold = useRef<Mesh>(null);
  const rippleA = useRef<Mesh>(null);
  const rippleB = useRef<Mesh>(null);
  const age = useRef(LIFE);
  const materials = useMemo(
    () => [0, 1, 2].map(() => new MeshBasicMaterial({ color: "#ffb90a", transparent: true, depthWrite: false })),
    [],
  );

  // Frees the per-instance ring materials on unmount (OWNER_RING_GEOMETRY is shared).
  useEffect(
    () => () => {
      for (const material of materials) material.dispose();
    },
    [materials],
  );

  useEffect(() => {
    age.current = 0;
  }, [seq]);

  useFrame((_, dt) => {
    if (!group.current || !planet) return;
    age.current = Math.min(LIFE, age.current + dt);
    const t = age.current;
    group.current.visible = t < LIFE;
    if (t >= LIFE) return;
    const base = visualRadius(planet) * RING_SCALE;
    // Held ring: bright at once, then fades.
    const k = t / LIFE;
    hold.current?.scale.setScalar(base * (1.18 - 0.18 * easeOut(Math.min(1, k * 3))));
    materials[0].opacity = 1 - k * k;
    // Two ripples leave the ring.
    const ripple = (mesh: Mesh | null, material: MeshBasicMaterial, delay: number) => {
      if (!mesh) return;
      const u = Math.max(0, (t - delay) / (LIFE - delay));
      mesh.visible = u > 0;
      mesh.scale.setScalar(base * (1 + 0.9 * easeOut(u)));
      material.opacity = 0.7 * (1 - u);
    };
    ripple(rippleA.current, materials[1], 0);
    ripple(rippleB.current, materials[2], RIPPLE_DELAY);
  });

  if (!planet) return null;
  return (
    <group ref={group} visible={false} position={[planet.x, planetLift(planet) + RING_LIFT + 0.01, planet.z]}>
      <mesh ref={hold} geometry={RING} material={materials[0]} renderOrder={RING_RENDER_ORDER + 1} raycast={noRaycast} />
      <mesh ref={rippleA} geometry={RING} material={materials[1]} renderOrder={RING_RENDER_ORDER + 1} raycast={noRaycast} />
      <mesh ref={rippleB} geometry={RING} material={materials[2]} renderOrder={RING_RENDER_ORDER + 1} raycast={noRaycast} />
    </group>
  );
}
