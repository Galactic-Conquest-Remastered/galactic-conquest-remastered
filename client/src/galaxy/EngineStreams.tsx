// Engine plumes behind a ship charging for a jump: one short additive plume per engine nozzle of its own model.
import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending,
  CanvasTexture,
  Color,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
} from "three";
import { planetById, type GalaxyState } from "./galaxyData";
import { HyperspaceJump } from "./scene/HyperspaceJump.js";
import { MotionGate } from "./scene/MotionGate.js";
import { ShipGltf } from "./scene/ShipGltf.js";
import { ShipModelRegistry } from "./scene/ShipModelRegistry.js";
import { PLUME_LENGTH, ShipLayout } from "./scene/ShipLayout.js";
import { rawColor, SHIP_LAYER } from "./sceneShared";

/** Plume length as a share of the hull length; ShipLayout keeps departing hulls far enough out for it. */
const STREAM_LEN = PLUME_LENGTH;
/** Plume starts this far (hull lengths) inside its nozzle, so it never floats off the stern. */
const NOZZLE_INSET = 0.02;
/** Narrowest plume, in hull lengths, so a tiny nozzle still shows. */
const MIN_WIDTH = 0.03;
/** Plume pool size; a model with more nozzles than this shows only the first ones. */
const MAX_STREAMS = 12;
const ENGINE_WHITE = new Color(1, 1, 1);
const ENGINE_BLUE = rawColor("#9fd0ff");

/** Plume texture: brightest at u=1 (the engine end), fading out toward u=0 and across the width. */
function plumeTexture(): CanvasTexture {
  const w = 128;
  const h = 32;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const img = ctx.createImageData(w, h);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const u = x / (w - 1);
        const v = y / (h - 1);
        const across = Math.exp(-((v - 0.5) * (v - 0.5)) * 36);
        const along = Math.pow(u, 1.6);
        const a = Math.min(1, across * along);
        const i = (y * w + x) * 4;
        img.data[i] = 255;
        img.data[i + 1] = 255;
        img.data[i + 2] = 255;
        img.data[i + 3] = Math.round(a * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  return new CanvasTexture(canvas);
}

/** Additive engine plumes trailing each nozzle of the charging ship; hidden otherwise. */
export function EngineStreams({ state }: { state: GalaxyState }) {
  const meshes = useRef<Array<Mesh | null>>([]);
  const geometry = useMemo(() => {
    // Long axis along local +X (bow direction), flat on the lane plane.
    const g = new PlaneGeometry(1, 1);
    g.rotateX(-Math.PI / 2);
    return g;
  }, []);
  const material = useMemo(
    () =>
      new MeshBasicMaterial({
        map: plumeTexture(),
        transparent: true,
        blending: AdditiveBlending,
        depthWrite: false,
        toneMapped: false,
      }),
    [],
  );

  // Frees the plume geometry, texture, and material on unmount.
  useEffect(
    () => () => {
      geometry.dispose();
      material.map?.dispose();
      material.dispose();
    },
    [geometry, material],
  );

  // Bake both sides' hulls up front so their nozzles are known before the first jump.
  const factionA = state.factions.a?.id;
  const factionB = state.factions.b?.id;
  useEffect(() => {
    void ShipGltf.instance.load(ShipModelRegistry.instance.forFaction("a", factionA));
    void ShipGltf.instance.load(ShipModelRegistry.instance.forFaction("b", factionB));
  }, [factionA, factionB]);

  useFrame(() => {
    const flight = MotionGate.instance.flight();
    const charge = MotionGate.instance.windupProgress();
    const from = flight ? planetById(state, flight.move.fromPlanetId) : undefined;
    const to = flight ? planetById(state, flight.move.toPlanetId) : undefined;
    const spec = flight
      ? ShipModelRegistry.instance.forFaction(flight.move.side, state.factions[flight.move.side]?.id)
      : undefined;
    const engines = spec ? (ShipGltf.instance.ready(spec)?.engines ?? []) : [];
    const active = Boolean(flight && from && to && charge > 0 && engines.length > 0);
    meshes.current.forEach((mesh, i) => {
      if (mesh) mesh.visible = active && i < engines.length;
    });
    if (!active || !from || !to) return;

    // Same hull pose the wind-up draws: the stern point of the hull at its lane anchor, heading down the lane
    // (every departure, including one flying to a battle it will lose, orbits to that anchor first).
    const hull = ShipLayout.instance.laneAnchor(from, flight!.move.side, to);
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const yaw = HyperspaceJump.instance.yawToward(dx, dz);
    const L = hull.length;
    const c = Math.cos(yaw);
    const s = Math.sin(yaw);
    // Hull-local point (length 1, bow +X) to world, with the same yaw rotation the hull mesh uses.
    const toWorld = (lx: number, ly: number, lz: number) => ({
      x: hull.x + (lx * c + lz * s) * L,
      y: hull.y + ly * L,
      z: hull.z + (lz * c - lx * s) * L,
    });
    // Opacity and glow build with the charge; a faint flicker keeps it alive.
    const flicker = 1 + 0.06 * Math.sin(performance.now() / 45);
    const glow = (0.25 + 0.75 * charge) * flicker;
    material.opacity = Math.min(1, glow);
    material.color.copy(ENGINE_WHITE).lerp(ENGINE_BLUE, 0.4).multiplyScalar(0.4 + 1.6 * charge);

    meshes.current.forEach((mesh, i) => {
      const nozzle = engines[i];
      if (!mesh || !nozzle) return;
      // The plume runs backward from just inside the nozzle, so its bright end sits on the engine.
      const center = toWorld(nozzle.x + NOZZLE_INSET - STREAM_LEN / 2, nozzle.y, nozzle.z);
      mesh.position.set(center.x, center.y + 0.01, center.z);
      mesh.rotation.set(0, yaw, 0);
      mesh.scale.set(STREAM_LEN * L, 1, Math.max(nozzle.width, MIN_WIDTH) * L);
    });
  });

  return (
    <>
      {Array.from({ length: MAX_STREAMS }, (_, i) => (
        <mesh
          key={i}
          ref={(node) => {
            meshes.current[i] = node;
          }}
          geometry={geometry}
          material={material}
          renderOrder={SHIP_LAYER.engine}
          visible={false}
          frustumCulled={false}
        />
      ))}
    </>
  );
}
