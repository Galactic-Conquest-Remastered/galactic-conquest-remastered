// Capital-ship hulls loaded from faction glTF files and posed from the fleet matrix buffer.
import { useEffect, useRef, useState } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Matrix4, MeshBasicMaterial, NoBlending, NormalBlending, type Group, type InstancedBufferAttribute, type InstancedMesh, type Material, type Mesh } from "three";
import type { Side } from "./galaxyData";
import { ShipGltf, type ShipPart } from "./scene/ShipGltf";
import { ShipModelRegistry } from "./scene/ShipModelRegistry";
import { SHIP_LAYER, noRaycast } from "./sceneShared";

const _matrix = new Matrix4();
/** Draw order of a fading hull's depth-only pass: just before its color pass, so only its nearest faces blend. */
const DEPTH_PASS_ORDER = SHIP_LAYER.hull - 0.5;

/** Depth-only twin of a hull material: writes depth, no color, on the same faces. */
function depthOnly(material: Material): Material {
  return new MeshBasicMaterial({ colorWrite: false, depthWrite: true, transparent: true, blending: NoBlending, side: material.side });
}

type ShipInstancesProps = {
  side: Side;
  /** Faction flying these hulls; picks the model, falling back to the side's default. */
  factionId?: string;
  matrices: InstancedBufferAttribute;
  alphas?: Float32Array;
  done?: boolean;
  /** Hulls that take no clicks or hover (waiting to respawn). */
  inert?: ReadonlySet<number>;
  bindMeshes?: (meshes: InstancedMesh[]) => void;
  /** Hull click, with the instance index of that ship. */
  onPick?: (index: number) => void;
};

type HullProps = {
  index: number;
  parts: ShipPart[];
  matrices: InstancedBufferAttribute;
  alphas?: Float32Array;
  done: boolean;
  onPick?: (index: number) => void;
};

// One posed hull reading its world matrix from the shared fleet buffer.
function PosedHull({ index, parts, matrices, alphas, done, onPick }: HullProps) {
  const gl = useThree((s) => s.gl);
  const ref = useRef<Group>(null);
  const depth = useRef<Group>(null);
  const fadeMats = useRef<{ color: Material[]; depth: Material[] } | null>(null);
  useEffect(() => {
    return () => {
      if (!fadeMats.current) return;
      for (const m of [...fadeMats.current.color, ...fadeMats.current.depth]) m.dispose();
      fadeMats.current = null;
    };
  }, [parts]);
  useFrame(() => {
    const group = ref.current;
    if (!group) return;
    _matrix.fromArray(matrices.array as Float32Array, index * 16);
    _matrix.decompose(group.position, group.quaternion, group.scale);
    const alpha = alphas ? (alphas[index] ?? 1) : 1;
    group.visible = group.scale.y > 1e-3 && alpha > 0.005;
    if (!group.visible) return;
    if (done) group.scale.multiplyScalar(0.86);
    const fading = alpha < 0.995;
    if (fading && !fadeMats.current) {
      fadeMats.current = {
        color: parts.map((part) => {
          const cloned = part.material.clone();
          cloned.transparent = true;
          // The shared hull material uses NoBlending to sort late; a fading hull needs real alpha blending.
          cloned.blending = NormalBlending;
          // Depth comes from the depth-only pass, so the hull's far faces never blend through its near ones.
          cloned.depthWrite = false;
          return cloned;
        }),
        depth: parts.map((part) => depthOnly(part.material)),
      };
    }
    if (depth.current) depth.current.visible = fading;
    parts.forEach((part, i) => {
      const mesh = group.children[i] as Mesh | undefined;
      const depthMesh = depth.current?.children[i] as Mesh | undefined;
      const mats = fadeMats.current;
      if (fading && mats) {
        const mat = mats.color[i]!;
        mat.opacity = alpha;
        if (mesh && mesh.material !== mat) mesh.material = mat;
        if (depthMesh && depthMesh.material !== mats.depth[i]) depthMesh.material = mats.depth[i]!;
      } else if (mesh && mesh.material !== part.material) {
        mesh.material = part.material;
      }
    });
  });
  return (
    <group
      ref={ref}
      onClick={
        onPick
          ? (event) => {
              event.stopPropagation();
              onPick(index);
            }
          : undefined
      }
      onPointerOver={
        onPick
          ? (event) => {
              event.stopPropagation();
              gl.domElement.style.cursor = "pointer";
            }
          : undefined
      }
      onPointerOut={
        onPick
          ? (event) => {
              event.stopPropagation();
              gl.domElement.style.cursor = "";
            }
          : undefined
      }
    >
      {parts.map((part, partIndex) => (
        <mesh key={partIndex} geometry={part.geometry} material={part.material} renderOrder={SHIP_LAYER.hull} castShadow receiveShadow />
      ))}
      <group ref={depth} visible={false}>
        {parts.map((part, partIndex) => (
          <mesh key={partIndex} geometry={part.geometry} renderOrder={DEPTH_PASS_ORDER} raycast={noRaycast} />
        ))}
      </group>
    </group>
  );
}

// Draws one faction's glTF hulls from the live instance matrices.
export function ShipInstances({
  side,
  factionId,
  matrices,
  alphas,
  done = false,
  inert,
  onPick,
}: ShipInstancesProps) {
  const [parts, setParts] = useState<ShipPart[] | null>(null);
  useEffect(() => {
    let live = true;
    void ShipGltf.instance.load(ShipModelRegistry.instance.forFaction(side, factionId)).then((loaded) => {
      if (live) setParts(loaded.parts);
    });
    return () => {
      live = false;
    };
  }, [side, factionId]);
  const count = matrices.count;
  if (!parts || count === 0) return null;
  return (
    <>
      {Array.from({ length: count }, (_, index) => (
        <PosedHull
          key={index}
          index={index}
          parts={parts}
          matrices={matrices}
          alphas={alphas}
          done={done}
          onPick={inert?.has(index) ? undefined : onPick}
        />
      ))}
    </>
  );
}
