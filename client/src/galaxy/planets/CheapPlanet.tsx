// Unbaked look-colored globe: map stand-in while a recipe's bake shaders compile, or everywhere with `?planets=cheap`.
import { useEffect, useMemo } from "react";
import { Color, MeshBasicMaterial, MeshStandardMaterial } from "three";
import type { ThreeEvent } from "@react-three/fiber";
import type { PlanetLook } from "../model/types.js";
import { noRaycast, SPHERE_GEOMETRY } from "../sceneShared";

const LOOK_HEX: Record<PlanetLook, string> = {
  forest: "#3d6a38",
  jungle: "#2a5426",
  desert: "#c4a06a",
  city: "#6a6c72",
  lava: "#8a3018",
  ocean: "#2a5a88",
  ice: "#c5d6e6",
  rock: "#7a6c5c",
  gas: "#d4a070",
};

const HALO_HEX: Record<PlanetLook, string> = {
  forest: "#7ecf88",
  jungle: "#5cb86a",
  desert: "#e8c888",
  city: "#9aa4b0",
  lava: "#ff6a30",
  ocean: "#6ab4e8",
  ice: "#d8e8f8",
  rock: "#c0b4a4",
  gas: "#f0c898",
};

type CheapPlanetProps = {
  look: PlanetLook;
  onPointerOver?: (e: ThreeEvent<PointerEvent>) => void;
  onPointerOut?: (e: ThreeEvent<PointerEvent>) => void;
  onClick?: (e: ThreeEvent<MouseEvent>) => void;
};

// Shared unit sphere plus a faint atmosphere shell; clicks still hit the body.
export function CheapPlanet({ look, onPointerOver, onPointerOut, onClick }: CheapPlanetProps) {
  const surface = useMemo(() => {
    const lava = look === "lava";
    return new MeshStandardMaterial({
      color: new Color(LOOK_HEX[look]),
      roughness: lava ? 0.45 : 0.72,
      metalness: 0.08,
      emissive: new Color(lava ? "#c04010" : look === "city" ? "#3a2a10" : "#000000"),
      emissiveIntensity: lava ? 0.4 : look === "city" ? 0.12 : 0,
    });
  }, [look]);
  const halo = useMemo(
    () =>
      new MeshBasicMaterial({
        color: new Color(HALO_HEX[look]),
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
      }),
    [look],
  );
  useEffect(
    () => () => {
      surface.dispose();
      halo.dispose();
    },
    [surface, halo],
  );
  return (
    <group>
      <mesh
        geometry={SPHERE_GEOMETRY}
        material={surface}
        onPointerOver={onPointerOver}
        onPointerOut={onPointerOut}
        onClick={onClick}
      />
      <mesh geometry={SPHERE_GEOMETRY} material={halo} scale={1.06} raycast={noRaycast} />
    </group>
  );
}
