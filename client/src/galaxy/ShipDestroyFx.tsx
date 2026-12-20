// Ship destruction effect: camera pan to the dying hull, then white-hot flash, fireball, twin shockwave rings, chain pops, and debris.
import { useEffect, useMemo, useRef, type RefObject } from "react";
import { useFrame } from "@react-three/fiber";
import { AdditiveBlending, CanvasTexture, Color, SpriteMaterial, type Sprite } from "three";
import type { TurnFocusTarget } from "./CameraRig";
import { planetById, type GalaxyState } from "./galaxyData";
import { GlowTexture } from "./scene/GlowTexture.js";
import { DESTROY_LEAD_IN, MotionGate } from "./scene/MotionGate.js";
import { ShipLayout } from "./scene/ShipLayout.js";
import { labelHex, rawColor, SHIP_LAYER } from "./sceneShared";
import { MOTION_MS_PER_DESTROY } from "../net/wire/playback.js";
import { playExplosionSound } from "../ui/sounds";

/** Camera zoom distance while an explosion plays. */
const DESTROY_FOCUS_DIST = 22;
const SPARKS = 16;
const CORE_WHITE = new Color(1, 1, 1);
const FIRE_ORANGE = new Color("#ff8a2a");
const FIRE_YELLOW = new Color("#ffd27a");

/** Deterministic outward debris: direction, reach, and size per spark. */
const SPARK_DIRS = Array.from({ length: SPARKS }, (_, i) => {
  const a = (i / SPARKS) * Math.PI * 2 + i * 0.53;
  return {
    x: Math.cos(a),
    y: 0.35 * Math.sin(a * 2.3),
    z: Math.sin(a),
    reach: 1.4 + ((i * 7) % 5) * 0.45,
    size: 0.1 + ((i * 3) % 4) * 0.045,
  };
});
/** Chain-explosion pops along the hull: offset along x, start time, size. */
const POP_SPECS = [
  { ox: -0.55, oz: 0.12, at: 0.06, size: 1.3 },
  { ox: 0.5, oz: -0.1, at: 0.2, size: 1.5 },
  { ox: 0.05, oz: 0.2, at: 0.34, size: 1.8 },
] as const;

/** Soft hollow ring used for the shockwaves. */
function makeRingTexture(): CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
    g.addColorStop(0, "rgba(255,255,255,0)");
    g.addColorStop(0.66, "rgba(255,255,255,0)");
    g.addColorStop(0.86, "rgba(255,255,255,1)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
  }
  return new CanvasTexture(canvas);
}

/** Additive sprite material on a given texture. */
function additive(map: SpriteMaterial["map"]): SpriteMaterial {
  return new SpriteMaterial({
    map,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
  });
}

/** Fast-in, slow-out progress curve. */
function easeOut(x: number): number {
  const t = Math.min(1, Math.max(0, x));
  return 1 - (1 - t) * (1 - t);
}

/** Bell envelope: rises to 1 at `peak` then falls to 0 by `end`. */
function bell(e: number, peak: number, end: number): number {
  if (e <= 0 || e >= end) return 0;
  return e < peak ? e / peak : 1 - (e - peak) / (end - peak);
}

/** Draws the active destruction; nothing while the gate is not playing one. */
export function ShipDestroyFx({
  state,
  turnFocusRef,
}: {
  state: GalaxyState;
  turnFocusRef?: RefObject<TurnFocusTarget>;
}) {
  const flash = useRef<Sprite>(null);
  const fire = useRef<Sprite>(null);
  const ring1 = useRef<Sprite>(null);
  const ring2 = useRef<Sprite>(null);
  const pops = useRef<Array<Sprite | null>>([]);
  const sparks = useRef<Array<Sprite | null>>([]);
  /** Destroy action whose explosion sound has started, so each blast plays it once. */
  const soundKey = useRef<string | null>(null);
  const mats = useMemo(() => {
    const ring = makeRingTexture();
    return {
      ring,
      flash: additive(GlowTexture.texture),
      fire: additive(GlowTexture.texture),
      ring1: additive(ring),
      ring2: additive(ring),
      pop: additive(GlowTexture.texture),
      spark: additive(GlowTexture.texture),
    };
  }, []);

  // Frees the per-instance ring texture and sprite materials on unmount (GlowTexture is shared).
  useEffect(
    () => () => {
      mats.ring.dispose();
      mats.flash.dispose();
      mats.fire.dispose();
      mats.ring1.dispose();
      mats.ring2.dispose();
      mats.pop.dispose();
      mats.spark.dispose();
    },
    [mats],
  );

  useFrame(() => {
    const view = MotionGate.instance.destroyActive();
    if (!view) soundKey.current = null;
    else if (view.t >= DESTROY_LEAD_IN) {
      const key = `${view.action.side}:${view.action.id}:${view.action.seq}`;
      if (soundKey.current !== key) {
        soundKey.current = key;
        playExplosionSound(((view.t - DESTROY_LEAD_IN) * MOTION_MS_PER_DESTROY) / 1000);
      }
    }
    const planet = view ? planetById(state, view.action.planetId) : undefined;
    const parts = [flash.current, fire.current, ring1.current, ring2.current, ...pops.current, ...sparks.current];
    if (!view || !planet) {
      for (const part of parts) if (part) part.visible = false;
      return;
    }
    const at = ShipLayout.instance.spot(planet, view.action.side);
    if (turnFocusRef) {
      const dist = ShipLayout.instance.focusDistance(DESTROY_FOCUS_DIST, at.length);
      turnFocusRef.current = { active: true, x: at.x, z: at.z, dist, fast: false };
    }
    const blasting = view.t >= DESTROY_LEAD_IN;
    const e = Math.min(1, Math.max(0, (view.t - DESTROY_LEAD_IN) / (1 - DESTROY_LEAD_IN)));
    const side = rawColor(
      labelHex(
        view.action.side,
        state.factions[view.action.side].id,
        state.factions[view.action.side === "a" ? "b" : "a"].id,
      ),
    );
    const size = at.length;

    // White-hot flash: instant spike that decays quickly.
    const flashLevel = bell(e, 0.08, 0.5);
    if (flash.current) {
      flash.current.visible = blasting && flashLevel > 0.01;
      flash.current.position.set(at.x, at.y, at.z);
      flash.current.scale.setScalar(size * (1 + 3.2 * easeOut(e * 2)));
      mats.flash.color.copy(CORE_WHITE).multiplyScalar(3 * flashLevel);
    }
    // Fireball: orange core cooling to the faction colour as it swells and fades.
    const fireLevel = bell(e, 0.22, 0.85);
    if (fire.current) {
      fire.current.visible = blasting && fireLevel > 0.01;
      fire.current.position.set(at.x, at.y, at.z);
      fire.current.scale.setScalar(size * (0.9 + 3.4 * easeOut(e)));
      mats.fire.color.copy(FIRE_YELLOW).lerp(FIRE_ORANGE, e * 1.4).lerp(side, Math.max(0, e - 0.5) * 0.8).multiplyScalar(2 * fireLevel);
    }
    // Twin shockwave rings, the second slightly later and wider.
    for (const [ref, mat, delay, reach] of [
      [ring1.current, mats.ring1, 0, 6.5],
      [ring2.current, mats.ring2, 0.16, 8.5],
    ] as const) {
      if (!ref) continue;
      const k = Math.min(1, Math.max(0, (e - delay) / (1 - delay)));
      ref.visible = blasting && k > 0 && k < 1;
      ref.position.set(at.x, at.y, at.z);
      ref.scale.setScalar(size * (0.5 + reach * easeOut(k)));
      mat.color.copy(side).lerp(CORE_WHITE, 0.35).multiplyScalar(1.6 * (1 - k));
    }
    // Chain pops along the hull.
    mats.pop.color.copy(FIRE_YELLOW).lerp(CORE_WHITE, 0.4).multiplyScalar(2.2);
    POP_SPECS.forEach((spec, i) => {
      const sprite = pops.current[i];
      if (!sprite) return;
      const k = (e - spec.at) / 0.3;
      sprite.visible = blasting && k > 0 && k < 1;
      sprite.position.set(at.x + spec.ox * size, at.y, at.z + spec.oz * size);
      sprite.scale.setScalar(size * spec.size * (0.4 + 0.9 * easeOut(k)) * (1 - k * 0.6));
    });
    // Debris sparks decelerating outward, cooling from yellow to the faction colour.
    mats.spark.color.copy(FIRE_YELLOW).lerp(side, e).multiplyScalar(2.2 * (1 - e * 0.9));
    SPARK_DIRS.forEach((dir, i) => {
      const sprite = sparks.current[i];
      if (!sprite) return;
      sprite.visible = blasting && e < 1;
      const reach = size * dir.reach * easeOut(e);
      sprite.position.set(at.x + dir.x * reach, at.y + dir.y * reach * (1 + e), at.z + dir.z * reach);
      sprite.scale.setScalar(size * dir.size * (1 - e * 0.85));
    });
  });

  return (
    <>
      <sprite ref={flash} material={mats.flash} renderOrder={SHIP_LAYER.blast} visible={false} />
      <sprite ref={fire} material={mats.fire} renderOrder={SHIP_LAYER.blast} visible={false} />
      <sprite ref={ring1} material={mats.ring1} renderOrder={SHIP_LAYER.blast} visible={false} />
      <sprite ref={ring2} material={mats.ring2} renderOrder={SHIP_LAYER.blast} visible={false} />
      {POP_SPECS.map((_, i) => (
        <sprite
          key={`pop${i}`}
          ref={(node) => {
            pops.current[i] = node;
          }}
          material={mats.pop}
          renderOrder={SHIP_LAYER.blast}
          visible={false}
        />
      ))}
      {SPARK_DIRS.map((_, i) => (
        <sprite
          key={`spark${i}`}
          ref={(node) => {
            sparks.current[i] = node;
          }}
          material={mats.spark}
          renderOrder={SHIP_LAYER.blast}
          visible={false}
        />
      ))}
    </>
  );
}
