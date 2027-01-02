// Shared galaxy-scene constants: palette, sun, shared uniforms, geometries and per-look styles.
import {
  Color,
  DataTexture,
  FloatType,
  LinearSRGBColorSpace,
  NearestFilter,
  PlaneGeometry,
  RGBAFormat,
  RingGeometry,
  SphereGeometry,
  Vector2,
  Vector3,
} from "three";
import type { Side } from "./model/types.js";
import { AMBER_HEX, LANE_HEX, NEUTRAL_HEX, factionPalette } from "./model/presentation.js";

export { AMBER_HEX, LANE_HEX, NEUTRAL_HEX };
export const SUN_DIR = new Vector3(-0.65, 0.6, -0.2).normalize();

export const sharedUniforms = {
  uTime: { value: 0 },
  uSunDir: { value: SUN_DIR },
};

export const SPHERE_GEOMETRY = new SphereGeometry(1, 64, 48);
export const MARKER_RING_GEOMETRY = new RingGeometry(1, 1.07, 96).rotateX(-Math.PI / 2);
export const THIN_RING_GEOMETRY = new RingGeometry(1, 1.012, 160).rotateX(-Math.PI / 2);
export const FLAT_PLANE_GEOMETRY = new PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
/** Thin flat owner ring lying in the galactic plane around a planet's center. */
export const OWNER_RING_GEOMETRY = new RingGeometry(1, 1.022, 160).rotateX(-Math.PI / 2);
/** Hex color as raw display values for shaders that skip color management. */
export function rawColor(hex: string): Color {
  return new Color().setStyle(hex, LinearSRGBColorSpace);
}

/** Layout radius to world radius; planets are small against the galaxy, as in Empire at War. */
export const PLANET_SCALE = 1.8;
export const RING_SCALE = 2.9;
/** Draw rings after hyperlanes (order 1) and lane orbs (order 6) so the ring stays on top. */
export const RING_RENDER_ORDER = 10;
/**
 * Draw order of the fleet layer: after lanes (1), lane orbs (6), rings (10/11), vote tags (12), and planet
 * names and emblems (20/21), so hulls and their thrusters always cover those. Hulls are still depth-tested,
 * so a planet in front of a hull hides it. Jump and blast effects sit above the hull they wrap.
 */
export const SHIP_LAYER = { hull: 30, engine: 31, jumpBolt: 32, jumpGlow: 33, blast: 34 } as const;
/** Slight lift so the ring sits above coplanar lane ribbons. */
export const RING_LIFT = 0.02;
/** Lanes run to the planet center; the globe occludes the inner stretch. */
export const LANE_GAP_SCALE = 0;

/** Current camera zoom distance and whether the camera is still travelling, written by the camera rig each frame. */
export const cameraZoom = { dist: 25, moving: false };

/** Max planet titles the lane shader can fade behind. */
export const TITLE_MASK_MAX = 64;

/** Screen-space title ellipses (ndc x, y, rx, ry) written each frame for the lane shader. */
export const titleMasks = {
  count: 0,
  data: new Float32Array(TITLE_MASK_MAX * 4),
};

const TITLE_TEX = new DataTexture(titleMasks.data, TITLE_MASK_MAX, 1, RGBAFormat, FloatType);
TITLE_TEX.magFilter = NearestFilter;
TITLE_TEX.minFilter = NearestFilter;
TITLE_TEX.needsUpdate = true;

/** Title-mask uniforms shared by every shader that softens behind planet names (lanes, space backdrop). */
export const titleUniforms = {
  uTitles: { value: TITLE_TEX },
  uTitleCount: { value: 0 },
  uResolution: { value: new Vector2(1, 1) },
};

/** Publishes this frame's title masks to every shader that reads them. */
export function uploadTitleMasks(width: number, height: number): void {
  titleUniforms.uTitleCount.value = titleMasks.count;
  titleUniforms.uResolution.value.set(width, height);
  TITLE_TEX.needsUpdate = true;
}

/** Records one visible title so hyperlanes can soften behind it. */
export function writeTitleMask(x: number, y: number, rx: number, ry: number): void {
  const i = titleMasks.count;
  if (i >= TITLE_MASK_MAX) return;
  titleMasks.data[i * 4] = x;
  titleMasks.data[i * 4 + 1] = y;
  titleMasks.data[i * 4 + 2] = Math.max(rx, 1e-4);
  titleMasks.data[i * 4 + 3] = Math.max(ry, 1e-4);
  titleMasks.count = i + 1;
}

/** Screen-size multiplier for labels and badges: shrinks as the camera zooms out. */
export function labelZoomScale(dist: number): number {
  return Math.min(1, Math.max(0.45, 24 / dist));
}

/** Zoom distance up to which ship UI keeps its tuned size. */
const SHIP_UI_SHRINK_START = 24;
/** Smallest ship UI size, reached where planet names start to fade; well above the 0.45 floor of other labels. */
const SHIP_UI_FAR_SCALE = 0.7;

/** Screen-size multiplier shared by the plan tag over a hull and the Move/Cancel strip: shrinks gently with zoom. */
export function shipUiZoomScale(dist: number): number {
  const t = Math.min(1, Math.max(0, (dist - SHIP_UI_SHRINK_START) / (LABEL_FADE_START - SHIP_UI_SHRINK_START)));
  return 1 + (SHIP_UI_FAR_SCALE - 1) * t;
}

/** Visual radius of a standard world (layout radius 0.6 at planet scale 1); label sizes are tuned for it. */
const LABEL_REF_RADIUS = 0.6 * PLANET_SCALE;
/** Smallest share of the tuned size a faction hex may shrink to on a tiny world, so its emblem stays legible. */
const EMBLEM_MIN_SCALE = 0.7;
/** Smallest share for a planet name, so it stays readable. */
const NAME_MIN_SCALE = 0.65;
/** Largest share either may grow to on a big world. */
const LABEL_MAX_SCALE = 1.4;

/** Planet-size multipliers for the faction hex and the name, so both follow the globe without vanishing. */
export function planetLabelScale(planet: { radius: number }): { emblem: number; name: number } {
  const ratio = visualRadius(planet) / LABEL_REF_RADIUS;
  return {
    // The hex follows the globe on a softer curve; a linear shrink left it a speck on small worlds.
    emblem: Math.min(LABEL_MAX_SCALE, Math.max(EMBLEM_MIN_SCALE, Math.sqrt(ratio))),
    name: Math.min(LABEL_MAX_SCALE, Math.max(NAME_MIN_SCALE, ratio)),
  };
}

/** Zoom distances where idle planet rings start and finish fading; later than names so rings outlive them a little. */
export const RING_FADE_START = 70;
export const RING_FADE_END = 120;

/** Idle ring opacity multiplier for a zoom distance: full when close, gone at wide zoom where rings only clutter. */
export function ringFade(dist: number): number {
  const t = Math.min(1, Math.max(0, (dist - RING_FADE_START) / (RING_FADE_END - RING_FADE_START)));
  return 1 - t * t * (3 - 2 * t);
}

/** Zoom distances where callouts start and finish fading. */
export const LABEL_FADE_START = 60;
export const LABEL_FADE_END = 85;

/** Callout opacity for a zoom distance: full when close, smoothly gone when far. */
export function labelFade(dist: number): number {
  const t = Math.min(1, Math.max(0, (dist - LABEL_FADE_START) / (LABEL_FADE_END - LABEL_FADE_START)));
  return 1 - t * t * (3 - 2 * t);
}

/** Zoom distance where order banners switch to their compact form. */
export const BANNER_COMPACT_DIST = 75;

/** On-screen sphere radius for a planet. */
export function visualRadius(planet: { radius: number }): number {
  return planet.radius * PLANET_SCALE;
}

/** Planets float just above the map plane so rings, lanes, and the galaxy sit beneath them. */
export const PLANET_LIFT = 1.15;

/** Height of a planet's center above the map plane. */
export function planetLift(planet: { radius: number }): number {
  return visualRadius(planet) * PLANET_LIFT;
}

/** Height of a site's center, where its rings and lane ends sit: capturable worlds float above the plane, waypoints stay on it. */
export function siteHeight(planet: { radius: number; capturable: boolean }): number {
  return planet.capturable ? planetLift(planet) : 0;
}

/** Height of a lane endpoint: the site's center. */
export function laneHeight(planet: { radius: number; capturable: boolean }): number {
  return siteHeight(planet);
}

/** Label tint for a planet owner slot and faction. Neutral sites use the muted grey. */
export function labelHex(side: Side | null, factionId?: string | null, opponentFactionId?: string | null): string {
  if (side === null) return NEUTRAL_HEX;
  return factionPalette(side, factionId, opponentFactionId).labelHex;
}

/** Raycast stub that makes a mesh or sprite unpickable. */
export function noRaycast(): void {}

/** Faction color hex for a side slot and faction. */
export function sideHex(side: Side, factionId?: string | null, opponentFactionId?: string | null): string {
  return factionPalette(side, factionId, opponentFactionId).hex;
}

/** Stable 0..1 hash of an id, used to seed per-planet variation. */
export function hashId(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}
