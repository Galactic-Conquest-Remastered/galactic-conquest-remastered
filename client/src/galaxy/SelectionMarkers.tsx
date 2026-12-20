// Selection reticle: the planet's own ring turns bold and bright, with four corner ticks just outside. Hover lifts the ring.
import { useRef } from "react";
import { useFrame } from "@react-three/fiber";
import { type Group, MeshBasicMaterial, RingGeometry } from "three";
import type { Planet, Side } from "./galaxyData";
import { withMinRingWidth } from "./shaders/ringMinWidth";
import { RING_LIFT, RING_RENDER_ORDER, RING_SCALE, labelHex, noRaycast, siteHeight, visualRadius } from "./sceneShared";

// Short ticks hugging the ring: they frame the planet without competing with the ship and its order.
const TICK_SCALE = 1.1;
const TICK_ARC = (Math.PI / 180) * 7;
const TICK_COUNT = 4;

// Selection ring at the same width as the idle owner ring, so it sits exactly over it.
const BOLD_RING = new RingGeometry(1, 1.022, 160).rotateX(-Math.PI / 2);
// Four short arcs evenly spaced outside the ring, orbiting like a targeting reticle, at the idle ring width.
const TICKS = Array.from({ length: TICK_COUNT }, (_, i) =>
  new RingGeometry(1, 1.022, 24, 1, i * ((Math.PI * 2) / TICK_COUNT) - TICK_ARC / 2, TICK_ARC).rotateX(-Math.PI / 2),
);

// Every reticle ring keeps a minimum on-screen thickness so it stays a solid line when zoomed out.
const BOLD_MATERIAL = withMinRingWidth(
  new MeshBasicMaterial({
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  }),
);
const TICK_MATERIAL = withMinRingWidth(new MeshBasicMaterial({ transparent: true, opacity: 0.85, depthWrite: false }));
const HOVER_MATERIAL = withMinRingWidth(new MeshBasicMaterial({ transparent: true, opacity: 0.35, depthWrite: false }));
const MOVER_MATERIAL = withMinRingWidth(
  new MeshBasicMaterial({
    color: "#ffb90a",
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
  }),
);

type ShipMark = { x: number; z: number; radius: number; side: Side };

type SelectionMarkersProps = {
  selected?: Planet;
  ownerFactionId?: string;
  opponentFactionId?: string;
  hovered?: Planet;
  /** Hull that already holds this turn's move, when it is not the selection. */
  mover?: ShipMark | null;
};

// Four corner ticks that slowly orbit the reticle.
function OrbitTicks({ scale }: { scale: number }) {
  const ref = useRef<Group>(null);
  useFrame((_, dt) => {
    if (ref.current) ref.current.rotation.y += dt * 0.35;
  });
  return (
    <group ref={ref}>
      {TICKS.map((geometry, i) => (
        <mesh
          key={i}
          geometry={geometry}
          material={TICK_MATERIAL}
          scale={scale * TICK_SCALE}
          renderOrder={RING_RENDER_ORDER}
          raycast={noRaycast}
        />
      ))}
    </group>
  );
}

export function SelectionMarkers({ selected, ownerFactionId, opponentFactionId, hovered, mover = null }: SelectionMarkersProps) {
  // Reticle matches the idle owner ring; parked ships do not recolor it.
  if (selected) {
    const hex = labelHex(selected.owner, ownerFactionId, opponentFactionId);
    BOLD_MATERIAL.color.set(hex);
    TICK_MATERIAL.color.set(hex);
  }
  if (hovered) HOVER_MATERIAL.color.set("#dde7ec");
  const planetScale = selected ? visualRadius(selected) * RING_SCALE : 1;
  return (
    <>
      {selected ? (
        <group position={[selected.x, siteHeight(selected) + RING_LIFT, selected.z]}>
          <mesh
            geometry={BOLD_RING}
            material={BOLD_MATERIAL}
            scale={planetScale}
            renderOrder={RING_RENDER_ORDER}
            raycast={noRaycast}
          />
          <OrbitTicks scale={planetScale} />
        </group>
      ) : null}
      {mover ? (
        <mesh
          geometry={BOLD_RING}
          material={MOVER_MATERIAL}
          position={[mover.x, 0.035, mover.z]}
          scale={mover.radius}
          renderOrder={RING_RENDER_ORDER}
          raycast={noRaycast}
        />
      ) : null}
      {hovered && hovered !== selected && (
        <mesh
          geometry={BOLD_RING}
          material={HOVER_MATERIAL}
          position={[hovered.x, siteHeight(hovered) + RING_LIFT, hovered.z]}
          scale={visualRadius(hovered) * RING_SCALE}
          renderOrder={RING_RENDER_ORDER}
          raycast={noRaycast}
        />
      )}
    </>
  );
}
