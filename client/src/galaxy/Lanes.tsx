// Hyperspace lanes: dim static defaults, then a brighter order/flight overlay that keeps the lane's own color.
import { useEffect, useMemo, useRef, useState } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  DoubleSide,
  ShaderMaterial,
  SpriteMaterial,
  type Sprite,
} from "three";
import { planetById, type GalaxyState, type Lane, type Planet, type Side } from "./galaxyData";
import { LANE_FRAG, LANE_VERT } from "./shaders/laneShader";
import { FleetInteraction } from "./scene/FleetInteraction.js";
import { GlowTexture } from "./scene/GlowTexture.js";
import { MotionGate } from "./scene/MotionGate.js";
import {
  LANE_GAP_SCALE,
  labelHex,
  laneHeight,
  rawColor,
  sharedUniforms,
  titleMasks,
  titleUniforms,
  uploadTitleMasks,
  visualRadius,
} from "./sceneShared";

export type LaneTier = "commander" | "advisory";
export type LaneMark = { lane: Lane; tier: LaneTier };
/** Side each site counts as for lane tint (`territoryOwners`). */
type TerritoryOwners = ReadonlyMap<string, Side | null>;

const LANE_WIDTH = 0.12;
const DEFAULT_STRENGTH = 0.22;
const GREY = rawColor("#6e787e");
const WHITE = rawColor("#8b959b");
const OWNED_STRENGTH = 0.85;
const OWNED_WIDTH = 0.2;
const TRAVEL_SEC = 6.5;
const PAUSE_SEC = 2;
const ORB_COUNT = 3;
const ORB_SIZE = 0.58;

const PATH_STYLE = {
  commander: { tint: 0, strength: 1.7, width: 0.28 },
  advisory: { tint: 0.4, strength: 1.25, width: 0.18 },
};

const LANE_MATERIAL = new ShaderMaterial({
  vertexShader: LANE_VERT,
  fragmentShader: LANE_FRAG,
  uniforms: {
    uTime: sharedUniforms.uTime,
    uTitles: titleUniforms.uTitles,
    uTitleCount: titleUniforms.uTitleCount,
    uResolution: titleUniforms.uResolution,
  },
  transparent: true,
  depthWrite: false,
  depthTest: true,
  side: DoubleSide,
});

// Soft radial glow so the traveling beads do not read as stacked hard discs.
function orbGlowMaterial(): SpriteMaterial {
  return new SpriteMaterial({
    map: GlowTexture.texture,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
  });
}

const ORB_MAT = orbGlowMaterial();

type Quad = {
  sx: number;
  sy: number;
  sz: number;
  ex: number;
  ey: number;
  ez: number;
  length: number;
  px: number;
  pz: number;
  color: Color;
  strength: number;
  anim: number;
};

// Stable key for an undirected lane.
function laneKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

// One ribbon from planet A to B, trimmed to each world's visual radius.
function laneQuad(a: Planet, b: Planet, width: number, color: Color, strength: number, anim: number): Quad | null {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const dist = Math.hypot(dx, dz);
  if (dist < 1e-4) return null;
  const ux = dx / dist;
  const uz = dz / dist;
  const ga = visualRadius(a) * LANE_GAP_SCALE;
  const gb = visualRadius(b) * LANE_GAP_SCALE;
  const length = Math.max(0, dist - ga - gb);
  if (length < 1e-4) return null;
  return {
    sx: a.x + ux * ga,
    sy: laneHeight(a),
    sz: a.z + uz * ga,
    ex: b.x - ux * gb,
    ey: laneHeight(b),
    ez: b.z - uz * gb,
    length,
    px: -uz * (width / 2),
    pz: ux * (width / 2),
    color,
    strength,
    anim,
  };
}

// Packs ribbon quads into one draw.
function geometryFromQuads(quads: Quad[]): BufferGeometry {
  const count = quads.length;
  const pos = new Float32Array(count * 12);
  const lane = new Float32Array(count * 8);
  const len = new Float32Array(count * 4);
  const col = new Float32Array(count * 12);
  const strength = new Float32Array(count * 4);
  const anim = new Float32Array(count * 4);
  const side = new Float32Array(count * 12);
  const index: number[] = [];
  quads.forEach((q, quad) => {
    const corners: [number, number, number, number, number][] = [
      [q.sx + q.px, q.sy, q.sz + q.pz, 0, 1],
      [q.sx - q.px, q.sy, q.sz - q.pz, 0, -1],
      [q.ex + q.px, q.ey, q.ez + q.pz, q.length, 1],
      [q.ex - q.px, q.ey, q.ez - q.pz, q.length, -1],
    ];
    corners.forEach(([x, y, z, u, v], k) => {
      const i = quad * 4 + k;
      pos.set([x, y, z], i * 3);
      lane.set([u, v], i * 2);
      len[i] = q.length;
      strength[i] = q.strength;
      anim[i] = q.anim;
      col.set([q.color.r, q.color.g, q.color.b], i * 3);
      side.set([q.px * v, 0, q.pz * v], i * 3);
    });
    const o = quad * 4;
    index.push(o, o + 1, o + 2, o + 2, o + 1, o + 3);
  });
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(pos, 3));
  geo.setAttribute("aLane", new BufferAttribute(lane, 2));
  geo.setAttribute("aLen", new BufferAttribute(len, 1));
  geo.setAttribute("aColor", new BufferAttribute(col, 3));
  geo.setAttribute("aStrength", new BufferAttribute(strength, 1));
  geo.setAttribute("aAnim", new BufferAttribute(anim, 1));
  geo.setAttribute("aSide", new BufferAttribute(side, 3));
  geo.setIndex(index);
  return geo;
}

// Lane tint from the territory owners of its ends: side color, white when one end is owned, grey when neutral.
function territoryColor(ownerA: Side | null, ownerB: Side | null, factions: GalaxyState["factions"]): Color {
  if (ownerA !== null && ownerA === ownerB) {
    return rawColor(labelHex(ownerA, factions[ownerA].id, factions[ownerA === "a" ? "b" : "a"].id));
  }
  return ownerA !== null || ownerB !== null ? WHITE : GREY;
}

// Default lanes skip any hop that an order or an in-flight move is covering.
function buildDefaultGeometry(state: GalaxyState, owners: TerritoryOwners, hidden: ReadonlySet<string>): BufferGeometry {
  const quads: Quad[] = [];
  for (const raw of state.lanes) {
    if (hidden.has(laneKey(raw[0], raw[1]))) continue;
    const a = planetById(state, raw[0]);
    const b = planetById(state, raw[1]);
    if (!a || !b) continue;
    const ownerA = owners.get(a.id) ?? null;
    const ownerB = owners.get(b.id) ?? null;
    const owned = ownerA !== null || ownerB !== null;
    const territory = territoryColor(ownerA, ownerB, state.factions);
    const q = laneQuad(a, b, owned ? OWNED_WIDTH : LANE_WIDTH, territory, owned ? OWNED_STRENGTH : DEFAULT_STRENGTH, 0);
    if (q) quads.push(q);
  }
  return geometryFromQuads(quads);
}

// Overlay for a committed or in-flight hop. Replaces the default lane under it. In-flight hops skip the orbs (the hyperspace bolt runs there).
function buildOverlayGeometry(
  state: GalaxyState,
  owners: TerritoryOwners,
  hops: { lane: Lane; tier: LaneTier; inFlight?: boolean }[],
): { geo: BufferGeometry; orbs: Quad[] } {
  const quads: Quad[] = [];
  const orbs: Quad[] = [];
  const seen = new Set<string>();
  for (const hop of hops) {
    const key = laneKey(hop.lane[0], hop.lane[1]);
    if (seen.has(key)) continue;
    seen.add(key);
    const a = planetById(state, hop.lane[0]);
    const b = planetById(state, hop.lane[1]);
    if (!a || !b) continue;
    const style = PATH_STYLE[hop.tier];
    const color = territoryColor(owners.get(a.id) ?? null, owners.get(b.id) ?? null, state.factions).clone().lerp(WHITE, style.tint);
    const q = laneQuad(a, b, style.width, color, style.strength, 0);
    if (!q) continue;
    quads.push(q);
    if (!hop.inFlight) orbs.push(q);
  }
  return { geo: geometryFromQuads(quads), orbs };
}

// Three small glowing orbs that travel A→B, then wait before wrapping.
function LaneOrbs({ quad }: { quad: Quad }) {
  const sprites = useRef<(Sprite | null)[]>([null, null, null]);

  useFrame(() => {
    const cycle = TRAVEL_SEC + PAUSE_SEC;
    const t = sharedUniforms.uTime.value;
    for (let i = 0; i < ORB_COUNT; i++) {
      placeOrb(sprites.current[i], quad, ((t + (cycle * i) / ORB_COUNT) % cycle) / TRAVEL_SEC);
    }
  });

  return (
    <>
      {Array.from({ length: ORB_COUNT }, (_, i) => (
        <sprite
          key={i}
          ref={(sprite) => {
            sprites.current[i] = sprite;
          }}
          material={ORB_MAT}
          scale={ORB_SIZE}
          renderOrder={6}
        />
      ))}
    </>
  );
}

// Puts one orb on the ribbon, or hides it during the wrap delay.
function placeOrb(sprite: Sprite | null, quad: Quad, u: number): void {
  if (!sprite) return;
  const on = u >= 0 && u <= 1;
  sprite.visible = on;
  if (!on) return;
  sprite.position.set(
    quad.sx + (quad.ex - quad.sx) * u,
    quad.sy + (quad.ey - quad.sy) * u,
    quad.sz + (quad.ez - quad.sz) * u,
  );
}

// Renders default lanes, then the order/flight overlay and its traveling orbs.
export function Lanes({ state, owners, marks = [] }: { state: GalaxyState; owners: TerritoryOwners; marks?: LaneMark[] }) {
  const [, setGate] = useState(0);
  useEffect(() => MotionGate.instance.subscribe(() => setGate((n) => n + 1)), []);
  // Clear title masks first; planet sprites refill them, then this uploads.
  useFrame(() => {
    titleMasks.count = 0;
  }, -10);
  useFrame(({ gl, size }) => {
    uploadTitleMasks(size.width * gl.getPixelRatio(), size.height * gl.getPixelRatio());
  }, 10);
  const flight = MotionGate.instance.flight();
  const flightHops = useMemo(() => {
    if (!flight) return [];
    return FleetInteraction.instance.hopLanes(state, flight.move.fromPlanetId, flight.move.toPlanetId).map((lane) => ({
      lane,
      tier: "commander" as const,
      inFlight: true,
    }));
  }, [state, flight?.move.fromPlanetId, flight?.move.toPlanetId]);

  const hidden = useMemo(() => {
    const keys = new Set<string>();
    for (const mark of marks) keys.add(laneKey(mark.lane[0], mark.lane[1]));
    for (const hop of flightHops) keys.add(laneKey(hop.lane[0], hop.lane[1]));
    return keys;
  }, [marks, flightHops]);

  const hops = useMemo(() => [...flightHops, ...marks], [marks, flightHops]);
  const defaultGeo = useMemo(() => buildDefaultGeometry(state, owners, hidden), [state, owners, hidden]);
  const overlay = useMemo(() => buildOverlayGeometry(state, owners, hops), [state, owners, hops]);

  useEffect(
    () => () => {
      defaultGeo.dispose();
      overlay.geo.dispose();
    },
    [defaultGeo, overlay],
  );

  return (
    <>
      <mesh geometry={defaultGeo} material={LANE_MATERIAL} frustumCulled={false} renderOrder={1} />
      <mesh geometry={overlay.geo} material={LANE_MATERIAL} frustumCulled={false} renderOrder={1} />
      {overlay.orbs.map((quad, i) => (
        <LaneOrbs key={`${quad.sx}:${quad.sz}:${quad.ex}:${quad.ez}:${i}`} quad={quad} />
      ))}
    </>
  );
}
