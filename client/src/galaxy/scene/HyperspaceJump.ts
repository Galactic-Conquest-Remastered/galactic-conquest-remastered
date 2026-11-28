// Hyperspace move timeline: turn to the target, run up and fade into the entry flash, lane bolt, fade in and run out.
import { MOTION_MS_PER_MOVE } from "../../net/wire/playback.js";
import { easeTurn, lerpYaw as lerpYawAngle, yawDelta as signedYawDelta } from "./ShipTurn.js";

/** Hull hover point and world length over one planet. */
export type JumpEnd = { x: number; y: number; z: number; length: number };

/** World pose of a hull; stretch scales the bow axis, thin the other two (both 1 for a jump with no stretch). */
export type HullPose = {
  x: number;
  y: number;
  z: number;
  yaw: number;
  length: number;
  stretch: number;
  thin: number;
  visible: boolean;
  /** Bank about the bow axis in radians; positive dips the right (+Z) side. Omitted means level. */
  roll?: number;
  /** Hull opacity while fading into or out of hyperspace, 0..1. Omitted means fully shown. */
  alpha?: number;
};

/** Effect levels for one moment of a jump. Bolt head and tail run 0..1 from the origin hull to the arrival hull. */
export type JumpFx = {
  bolt: { tail: number; head: number; glow: number } | null;
  /** Entry flash at the departure point, 0..1. */
  flashFrom: number;
  /** Exit flash at the arrival point, 0..1. */
  flashTo: number;
};

/** Phase lengths in ms. Turn + entry put the entry flash at 874 ms, where the jump sound's burst sits; the bolt gets
 * the most time; the settle takes what is left of MOTION_MS_PER_MOVE. */
const TURN_MS = 644;
const ENTRY_MS = 230;
const TRAVEL_MS = 1500;
const EXIT_MS = 368;

/** Fraction of one move for a duration in ms. */
function share(ms: number): number {
  return ms / MOTION_MS_PER_MOVE;
}

/** Phase ends as fractions of one move. Short entry/exit windows keep jumps snappy. */
export const JUMP_PHASES = {
  turn: share(TURN_MS),
  entry: share(TURN_MS + ENTRY_MS),
  travel: share(TURN_MS + ENTRY_MS + TRAVEL_MS),
  exit: share(TURN_MS + ENTRY_MS + TRAVEL_MS + EXIT_MS),
} as const;

/** How a jump uses its lane: the hull runs up `runUp` before it vanishes and runs out `runOut` after it reappears;
 * the bolt carries it over the rest. Distances are world units from each hull's rest point. */
export type JumpPath = { dist: number; ux: number; uz: number; runUp: number; runOut: number };

/** Run-up before the hull vanishes, in hull lengths (shortened on short lanes). */
const RUN_UP = 0.9;
/** Longest run-out after the hull reappears, in hull lengths (shorter lanes get a shorter, slower run-out). */
const RUN_OUT = 1.3;
/** Most of the lane the run-up may take on a short lane. */
const RUN_UP_SHARE = 0.15;
/** Share of the bolt's travel time spent slowing down, so the ball reaches the exit point at the hull's run-out speed. */
const BOLT_SLOW = 0.2;
/** Ball speed on arrival as a share of its cruise speed; the hull reappears at this speed. */
const BOLT_ARRIVE = 0.5;
/** Share of the run-up over which the hull fades out under the entry flash. */
const FADE_OUT = 0.3;
/** Share of the run-out over which the hull fades in under the exit flash. */
const FADE_IN = 0.25;
/** Longest bolt as a share of the lane, reached when the tail sets off. */
const BOLT_TAIL = 0.4;

/** Gentle ease-out in 0..1 delegated to `ShipTurn` so turns match everywhere. */
function ease(s: number): number {
  return easeTurn(s);
}

/** Smooth 0..1 ramp between edges a and b. */
function smooth(a: number, b: number, x: number): number {
  const k = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return k * k * (3 - 2 * k);
}

/** Sine pulse that is 0 outside [a, b] and 1 at its middle. */
function pulse(t: number, a: number, b: number): number {
  if (t <= a || t >= b) return 0;
  return Math.sin((Math.PI * (t - a)) / (b - a));
}

/** Pure pose and effect curves for a ship move. */
export class HyperspaceJump {
  private static _instance: HyperspaceJump | undefined;

  private constructor() {}

  /** Shared timeline. */
  static get instance(): HyperspaceJump {
    HyperspaceJump._instance ??= new HyperspaceJump();
    return HyperspaceJump._instance;
  }

  /** Yaw that points the hull bow (+X) along a world XZ direction. */
  yawToward(dx: number, dz: number): number {
    return Math.atan2(-dz, dx);
  }

  /** Signed shorter-arc delta from yaw `a` to yaw `b`. */
  yawDelta(a: number, b: number): number {
    return signedYawDelta(a, b);
  }

  /** Angle blend along the shorter arc. */
  lerpYaw(a: number, b: number, s: number): number {
    return lerpYawAngle(a, b, s);
  }

  /** Candidate yaw nearest `from`, or `from` when there are none. */
  closestYaw(from: number, candidates: readonly number[]): number {
    if (candidates.length === 0) return from;
    let best = candidates[0]!;
    let bestAbs = Infinity;
    for (const yaw of candidates) {
      const d = Math.abs(this.yawDelta(from, yaw));
      if (d < bestAbs) {
        bestAbs = d;
        best = yaw;
      }
    }
    return best;
  }

  /** Heading along the neighbor lane closest to `preferYaw`. */
  laneYaw(
    from: { x: number; z: number },
    neighbors: readonly { x: number; z: number }[],
    preferYaw: number,
  ): number {
    const candidates = neighbors.map((to) => this.yawToward(to.x - from.x, to.z - from.z));
    return this.closestYaw(preferYaw, candidates);
  }

  /** A hull at rest over its planet. */
  parked(at: JumpEnd, yaw: number): HullPose {
    return { x: at.x, y: at.y, z: at.z, yaw, length: at.length, stretch: 1, thin: 1, visible: true };
  }

  /**
   * Run-up and run-out for a jump between two hull rest points on one lane. Each wants a fixed length in hull lengths;
   * on a short lane both shrink together so most of the lane stays bolt.
   */
  path(from: JumpEnd, to: JumpEnd): JumpPath {
    const dx = to.x - from.x;
    const dz = to.z - from.z;
    const dist = Math.hypot(dx, dz);
    const ux = dist > 1e-6 ? dx / dist : 1;
    const uz = dist > 1e-6 ? dz / dist : 0;
    const runUp = Math.min(from.length * RUN_UP, dist * RUN_UP_SHARE);
    // The ball cruises, slows to BOLT_ARRIVE of its cruise speed, and the hull reappears at that speed and eases to
    // rest over the run-out. Solve the cruise speed (distance per unit of travel progress) for the rest of the lane,
    // then size the run-out from it; long lanes cap it and the ball slows further to match.
    const exitShare = EXIT_MS / TRAVEL_MS;
    const rest = Math.max(0, dist - runUp);
    const cruise = rest / (1 - BOLT_SLOW + ((1 + BOLT_ARRIVE) * BOLT_SLOW) / 2 + (BOLT_ARRIVE * exitShare) / 2);
    const runOut = Math.min(to.length * RUN_OUT, (cruise * BOLT_ARRIVE * exitShare) / 2);
    return { dist, ux, uz, runUp, runOut };
  }

  /** Distance from the origin hull along the lane at move progress t: still, run-up, bolt, run-out, still. */
  along(t: number, path: JumpPath): number {
    const P = JUMP_PHASES;
    if (t < P.turn) return 0;
    if (t < P.entry) {
      // Accelerates from rest, so the hull pulls away on its own before the flash.
      const k = (t - P.turn) / (P.entry - P.turn);
      return path.runUp * k * k;
    }
    if (t < P.travel) return path.runUp + this.boltRun((t - P.entry) / (P.travel - P.entry), path);
    if (t < P.exit) {
      // Decelerates to rest on the arrival point.
      const q = 1 - (t - P.travel) / (P.exit - P.travel);
      return path.dist - path.runOut * q * q;
    }
    return path.dist;
  }

  /**
   * Bolt distance past the run-up at travel progress s in [0, 1]: cruise, then slow down over the last BOLT_SLOW so the
   * ball arrives at the speed the hull reappears with, mirroring the hull's own run-up into the entry flash.
   */
  private boltRun(s: number, path: JumpPath): number {
    const span = Math.max(0, path.dist - path.runUp - path.runOut);
    // Speeds in distance per unit of travel progress. The hull reappears at 2 * runOut / exit time (its run-out
    // decelerates to rest); `path` sizes the run-out so this never exceeds the average, the cap is only a guard.
    const endSpeed = Math.min((2 * path.runOut * TRAVEL_MS) / EXIT_MS, span);
    const cruise = (span - (endSpeed * BOLT_SLOW) / 2) / (1 - BOLT_SLOW / 2);
    const slowAt = 1 - BOLT_SLOW;
    if (s <= slowAt) return cruise * s;
    const k = s - slowAt;
    return cruise * s - ((cruise - endSpeed) * k * k) / (2 * BOLT_SLOW);
  }

  /** Hull pose at linear move progress t in [0, 1]; startYaw is the heading it already holds (an order turn). */
  pose(t: number, from: JumpEnd, to: JumpEnd, parkYaw: number, startYaw: number = parkYaw): HullPose {
    const P = JUMP_PHASES;
    const path = this.path(from, to);
    const travelYaw = this.yawToward(to.x - from.x, to.z - from.z);

    if (t < P.turn) {
      return this.parked(from, this.lerpYaw(startYaw, travelYaw, ease(t / P.turn)));
    }
    if (t >= P.exit) {
      return this.parked(to, this.lerpYaw(travelYaw, parkYaw, ease((t - P.exit) / (1 - P.exit))));
    }
    const u = this.along(t, path);
    const frac = path.dist > 1e-6 ? u / path.dist : 0;
    let alpha = 0;
    if (t < P.entry) alpha = 1 - smooth(1 - FADE_OUT, 1, (t - P.turn) / (P.entry - P.turn));
    else if (t >= P.travel) alpha = smooth(0, FADE_IN, (t - P.travel) / (P.exit - P.travel));
    const length = t < P.travel ? from.length : to.length;
    return {
      x: from.x + path.ux * u,
      y: from.y + (to.y - from.y) * frac,
      z: from.z + path.uz * u,
      yaw: travelYaw,
      length,
      stretch: 1,
      thin: 1,
      visible: alpha > 0.005,
      alpha,
    };
  }

  /** Bolt and flash levels at linear move progress t in [0, 1]; the bolt head sits where the hull is. */
  fx(t: number, from: JumpEnd, to: JumpEnd): JumpFx {
    const P = JUMP_PHASES;
    const path = this.path(from, to);
    const span = Math.max(path.dist, 1e-6);
    const flashFrom = pulse(t, P.turn + (P.entry - P.turn) * 0.55, P.entry + share(115));
    // Mirror of the entry flash around the moment the hull reappears.
    const entryLead = (P.entry - P.turn) * 0.45;
    const flashTo = pulse(t, P.travel - share(115), P.travel + entryLead);
    let bolt: JumpFx["bolt"] = null;
    if (t >= P.entry && t < P.travel) {
      // The head carries the hull's position; the tail sets off once the bolt is BOLT_TAIL long and closes into the
      // head on the exit point, where the hull reappears.
      const s = (t - P.entry) / (P.travel - P.entry);
      const tailS = Math.max(0, (s - BOLT_TAIL) / (1 - BOLT_TAIL));
      bolt = {
        head: (path.runUp + this.boltRun(s, path)) / span,
        tail: (path.runUp + this.boltRun(tailS, path)) / span,
        glow: Math.min(1, s * 10 + 0.3),
      };
    }
    return { bolt, flashFrom, flashTo };
  }
}
