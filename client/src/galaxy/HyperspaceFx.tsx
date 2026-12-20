// Hyperspace effects for the moving ship: entry and exit flashes with a streak flare, and the glowing bolt on the lane.
import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  ShaderMaterial,
  SpriteMaterial,
  Vector3,
  type Mesh,
  type Sprite,
} from "three";
import {
  cancelHyperspaceEnterSound,
  playHyperspaceEnterSound,
  playHyperspaceExitSound,
  startHyperspaceInside,
  stopHyperspaceInside,
} from "../ui/sounds";
import { planetById, type GalaxyState } from "./galaxyData";
import { GlowTexture } from "./scene/GlowTexture.js";
import { HyperspaceJump, type JumpEnd } from "./scene/HyperspaceJump.js";
import { HyperspaceSoundCues } from "./scene/HyperspaceSound.js";
import { MotionGate } from "./scene/MotionGate.js";
import { ShipLayout } from "./scene/ShipLayout.js";
import { labelHex, laneHeight, rawColor, SHIP_LAYER } from "./sceneShared";
import { EngineStreams } from "./EngineStreams";

const BOLT_WIDTH = 0.7;
/** World size of the bolt head's halo and core sprites; the entry and exit flashes are sized from the halo. */
const HEAD_HALO = 1.3;
const HEAD_CORE = 0.45;
const BOLT_LIFT = 0.02;
const HYPER_BLUE = rawColor("#8cc4ff");
const CORE_WHITE = new Color(1, 1, 1);

const BOLT_VERT = /* glsl */ `
varying vec2 vUv;

void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const BOLT_FRAG = /* glsl */ `
uniform float uHead;
uniform float uTail;
uniform float uGlow;
uniform float uLen;
uniform vec3 uColor;
uniform vec3 uCore;
varying vec2 vUv;

void main() {
  float u = vUv.x;
  float v = vUv.y * 2.0 - 1.0;
  float span = max(uHead - uTail, 1e-4);
  float body = pow(clamp((u - uTail) / span, 0.0, 1.0), 1.8) * step(uTail, u);
  float front = exp(-max(u - uHead, 0.0) * uLen * 14.0);
  float a = u <= uHead ? body : front;
  float core = exp(-v * v * 60.0);
  float halo = exp(-v * v * 6.0);
  gl_FragColor = vec4((uCore * core * 2.2 + uColor * halo * 0.9) * a * uGlow, 1.0);
}
`;

/** Additive glow sprite material on the shared radial texture. */
function glowMaterial(): SpriteMaterial {
  return new SpriteMaterial({
    map: GlowTexture.texture,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
  });
}

type Route = {
  key: string;
  from: JumpEnd;
  to: JumpEnd;
  laneA: Vector3;
  laneB: Vector3;
  /** Where the hull vanishes and reappears, at hull height; the flashes sit there. */
  entryAt: Vector3;
  exitAt: Vector3;
  dir: Vector3;
  color: Color;
};

const _a = new Vector3();
const _b = new Vector3();
const _p = new Vector3();

/** Draws the active move's hyperspace effects; nothing while the gate is idle. */
export function HyperspaceFx({ state }: { state: GalaxyState }) {
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const bolt = useRef<Mesh>(null);
  const headHalo = useRef<Sprite>(null);
  const headCore = useRef<Sprite>(null);
  const flash = useRef<Sprite>(null);
  const flare = useRef<Sprite>(null);
  const route = useRef<Route | null>(null);
  /** Enter, inside and exit sound cues for the active jump; closed when the map unmounts. */
  const cues = useMemo(
    () =>
      new HyperspaceSoundCues({
        enter: playHyperspaceEnterSound,
        startInside: startHyperspaceInside,
        stopInside: stopHyperspaceInside,
        exit: playHyperspaceExitSound,
        cancelEnter: cancelHyperspaceEnterSound,
      }),
    [],
  );
  useEffect(() => () => cues.stop(), [cues]);

  const mats = useMemo(
    () => ({ halo: glowMaterial(), core: glowMaterial(), flash: glowMaterial(), flare: glowMaterial() }),
    [],
  );
  const boltMat = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: BOLT_VERT,
        fragmentShader: BOLT_FRAG,
        uniforms: {
          uHead: { value: 0 },
          uTail: { value: 0 },
          uGlow: { value: 0 },
          uLen: { value: 1 },
          uColor: { value: new Color() },
          uCore: { value: CORE_WHITE },
        },
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        toneMapped: false,
      }),
    [],
  );
  const boltGeo = useMemo(() => {
    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(new Float32Array(12), 3));
    geo.setAttribute("uv", new BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 1, 1, 0]), 2));
    geo.setIndex([0, 2, 1, 1, 2, 3]);
    return geo;
  }, []);

  // Frees the bolt geometry and per-instance materials on unmount (GlowTexture is shared).
  useEffect(
    () => () => {
      boltGeo.dispose();
      boltMat.dispose();
      mats.halo.dispose();
      mats.core.dispose();
      mats.flash.dispose();
      mats.flare.dispose();
    },
    [boltGeo, boltMat, mats],
  );

  // Recomputes the route endpoints when a new move starts.
  const routeFor = (side: "a" | "b", id: string, fromId: string, toId: string): Route | null => {
    const key = `${side}:${id}:${fromId}>${toId}`;
    if (route.current?.key === key) return route.current;
    const from = planetById(state, fromId);
    const to = planetById(state, toId);
    if (!from || !to) return null;
    // Same rest points and path as the hull pose, so the bolt head and both flashes sit where the hull is.
    const hoverFrom = ShipLayout.instance.laneAnchor(from, side, to);
    const hoverTo = ShipLayout.instance.arrivalAnchor(to, side, from);
    const path = HyperspaceJump.instance.path(hoverFrom, hoverTo);
    const dir = new Vector3(path.ux, 0, path.uz);
    const entryAt = new Vector3(hoverFrom.x, hoverFrom.y, hoverFrom.z).addScaledVector(dir, path.runUp);
    const exitAt = new Vector3(hoverTo.x, hoverTo.y, hoverTo.z).addScaledVector(dir, -path.runOut);
    const laneA = new Vector3(hoverFrom.x, laneHeight(from) + BOLT_LIFT, hoverFrom.z);
    const laneB = new Vector3(hoverTo.x, laneHeight(to) + BOLT_LIFT, hoverTo.z);
    const pos = boltGeo.getAttribute("position") as BufferAttribute;
    const px = -dir.z * (BOLT_WIDTH / 2);
    const pz = dir.x * (BOLT_WIDTH / 2);
    pos.setXYZ(0, laneA.x + px, laneA.y, laneA.z + pz);
    pos.setXYZ(1, laneA.x - px, laneA.y, laneA.z - pz);
    pos.setXYZ(2, laneB.x + px, laneB.y, laneB.z + pz);
    pos.setXYZ(3, laneB.x - px, laneB.y, laneB.z - pz);
    pos.needsUpdate = true;
    boltGeo.computeBoundingSphere();
    route.current = {
      key,
      from: hoverFrom,
      to: hoverTo,
      laneA,
      laneB,
      entryAt,
      exitAt,
      dir,
      color: rawColor(
        labelHex(side, state.factions[side].id, state.factions[side === "a" ? "b" : "a"].id),
      ).lerp(HYPER_BLUE, 0.5),
    };
    return route.current;
  };

  // Screen-space angle of the travel direction at a world point, for the streak flare.
  const screenAngle = (at: Vector3, dir: Vector3): number => {
    _a.copy(at).project(camera);
    _b.copy(at).add(dir).project(camera);
    return Math.atan2((_b.y - _a.y) * size.height, (_b.x - _a.x) * size.width);
  };

  useFrame(() => {
    const flight = MotionGate.instance.flight();
    const r = flight ? routeFor(flight.move.side, flight.move.id, flight.move.fromPlanetId, flight.move.toPlanetId) : null;
    // Jump sounds: the enter clip rides the engine charge-up, then the loop and exit follow the move's own timeline.
    cues.update(
      flight
        ? {
            key: `${flight.move.side}:${flight.move.id}:${flight.move.fromPlanetId}>${flight.move.toPlanetId}`,
            launched: flight.launched,
            t: flight.t,
            windup: MotionGate.instance.windupProgress(),
          }
        : null,
    );
    const parts = [bolt.current, headHalo.current, headCore.current, flash.current, flare.current];
    if (!flight || !r) {
      for (const part of parts) if (part) part.visible = false;
      return;
    }
    const fx = HyperspaceJump.instance.fx(flight.t, r.from, r.to);
    const b = fx.bolt;
    if (bolt.current) bolt.current.visible = b != null;
    if (b) {
      const u = boltMat.uniforms;
      u.uHead.value = b.head;
      u.uTail.value = b.tail;
      u.uGlow.value = b.glow;
      u.uLen.value = r.laneA.distanceTo(r.laneB);
      (u.uColor.value as Color).copy(r.color);
      _p.lerpVectors(r.laneA, r.laneB, b.head);
      const headOn = b.head < 1 && b.head > b.tail;
      for (const [sprite, mat, scale, gain] of [
        [headHalo.current, mats.halo, HEAD_HALO, 2.2],
        [headCore.current, mats.core, HEAD_CORE, 3.5],
      ] as const) {
        if (!sprite) continue;
        sprite.visible = headOn;
        sprite.position.copy(_p);
        sprite.scale.setScalar(scale);
        mat.color.copy(sprite === headCore.current ? CORE_WHITE : r.color).multiplyScalar(gain * b.glow);
      }
    } else {
      if (headHalo.current) headHalo.current.visible = false;
      if (headCore.current) headCore.current.visible = false;
    }

    const atFrom = fx.flashFrom >= fx.flashTo;
    const level = Math.max(fx.flashFrom, fx.flashTo);
    _p.copy(atFrom ? r.entryAt : r.exitAt);
    // Sized from the travelling glow ball: the entry reads as the ball lighting up, the exit as it bursting.
    if (flash.current) {
      flash.current.visible = level > 0.01;
      flash.current.position.copy(_p);
      flash.current.scale.setScalar(HEAD_HALO * (0.6 + 0.9 * level));
      mats.flash.color.copy(CORE_WHITE).lerp(r.color, 0.4).multiplyScalar(1.6 * level);
    }
    if (flare.current) {
      flare.current.visible = level > 0.01;
      flare.current.position.copy(_p);
      flare.current.scale.set(HEAD_HALO * 3 * level, HEAD_HALO * 0.12 * (0.5 + level), 1);
      mats.flare.rotation = screenAngle(_p, r.dir);
      mats.flare.color.copy(r.color).lerp(CORE_WHITE, 0.4).multiplyScalar(1.8 * level);
    }
  });

  return (
    <>
      <EngineStreams state={state} />
      <mesh ref={bolt} geometry={boltGeo} material={boltMat} frustumCulled={false} renderOrder={SHIP_LAYER.jumpBolt} visible={false} />
      <sprite ref={headHalo} material={mats.halo} renderOrder={SHIP_LAYER.jumpGlow} visible={false} />
      <sprite ref={headCore} material={mats.core} renderOrder={SHIP_LAYER.jumpGlow} visible={false} />
      <sprite ref={flash} material={mats.flash} renderOrder={SHIP_LAYER.jumpGlow} visible={false} />
      <sprite ref={flare} material={mats.flare} renderOrder={SHIP_LAYER.jumpGlow} visible={false} />

    </>
  );
}
