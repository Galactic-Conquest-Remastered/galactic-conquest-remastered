// Inertial turn tracker for capital hulls: yaw rate builds up, cruises, and brakes to a stop, and the hull banks into the turn.

/** Turn speed-up over the original 1.5 rad/s, 1.75 rad/s^2 tuning (user: 30% faster on 2026-11-20, then 15% more on 2026-12-09). */
const TURN_PACE = 1.3 * 1.15;
/** Top yaw rate (rad/s) of a capital hull (~128 deg/s). */
export const TURN_SPEED_RAD = 1.5 * TURN_PACE;
/** Yaw acceleration and braking (rad/s^2); scaled by pace squared so every turn takes 1/TURN_PACE of its old time. */
export const TURN_ACCEL_RAD = 1.75 * TURN_PACE * TURN_PACE;
/** Kept for `easeTurn`: start speed is (1 + k), end speed is (1 - k) of average. */
export const TURN_DECEL = 0.25;
/** Bank per unit of yaw rate (rad of roll per rad/s). */
const BANK_PER_RATE = 0.18;
/** Largest bank angle (~12 deg). */
const MAX_BANK = 0.21;
/** Time constant (s) for the bank to lean in and level out. */
const BANK_TAU = 0.45;
/** Heading error (rad) and rate (rad/s) under which a turn counts as settled. */
const SETTLE_YAW = 1e-3;
const SETTLE_RATE = 0.03;

/** One hull's heading and yaw rate. */
type TurnTrack = { yaw: number; rate: number };

/** One hull's measured heading and current bank. */
type BankTrack = { yaw: number; roll: number };

/** Signed shorter-arc delta from yaw `a` to yaw `b`. */
export function yawDelta(a: number, b: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** Shortest-arc blend between two yaws. */
export function lerpYaw(a: number, b: number, s: number): number {
  return a + yawDelta(a, b) * s;
}

/** Gentle ease-out in [0, 1] used by the jump timeline's scripted turn and settle. */
export function easeTurn(s: number): number {
  const t = Math.min(1, Math.max(0, s));
  return t + TURN_DECEL * t * (1 - t);
}

/** Result of stepping one hull's turn for a frame. */
export type TurnStep = {
  yaw: number;
  turning: boolean;
};

/** Tracks heading, yaw rate, and bank per hull so turns keep their momentum across retargets. */
export class ShipTurn {
  private readonly tracks = new Map<string, TurnTrack>();
  private readonly banks = new Map<string, BankTrack>();

  /** Latest heading stored for `key`, if any. */
  current(key: string): number | undefined {
    return this.tracks.get(key)?.yaw;
  }

  /** Current yaw rate (rad/s) for `key`; 0 when unknown. */
  rate(key: string): number {
    return this.tracks.get(key)?.rate ?? 0;
  }

  /** Places `key` at `yaw` with no spin; scripted motion (orbit, jump) drives the heading this way. */
  snap(key: string, yaw: number): void {
    this.tracks.set(key, { yaw, rate: 0 });
  }

  /** Advances `key` toward `targetYaw` by `delta` seconds: accelerate, cruise, then brake to land on the target. */
  step(key: string, targetYaw: number, delta: number, initialYaw = targetYaw): TurnStep {
    let track = this.tracks.get(key);
    if (!track) {
      track = { yaw: initialYaw, rate: 0 };
      this.tracks.set(key, track);
    }
    const dt = Math.max(0, delta);
    const remaining = yawDelta(track.yaw, targetYaw);
    if (Math.abs(remaining) < SETTLE_YAW && Math.abs(track.rate) < SETTLE_RATE) {
      track.yaw = targetYaw;
      track.rate = 0;
      return { yaw: track.yaw, turning: false };
    }
    if (dt === 0) return { yaw: track.yaw, turning: true };
    // Fastest rate that can still brake to zero by the target, capped at the hull's top rate.
    const brake = Math.sqrt(2 * TURN_ACCEL_RAD * Math.abs(remaining));
    const wanted = Math.sign(remaining) * Math.min(TURN_SPEED_RAD, brake);
    const maxChange = TURN_ACCEL_RAD * dt;
    track.rate += Math.min(maxChange, Math.max(-maxChange, wanted - track.rate));
    const move = track.rate * dt;
    if (Math.sign(move) === Math.sign(remaining) && Math.abs(move) >= Math.abs(remaining)) {
      track.yaw = targetYaw;
      track.rate = 0;
      return { yaw: track.yaw, turning: false };
    }
    track.yaw += move;
    return { yaw: track.yaw, turning: true };
  }

  /** Roll (rad) for a hull now at `yaw`: leans into the measured turn and levels out slowly, like a heavy ship. */
  bank(key: string, yaw: number, delta: number): number {
    const track = this.banks.get(key);
    if (!track || delta <= 0) {
      if (!track) this.banks.set(key, { yaw, roll: 0 });
      else track.yaw = yaw;
      return track?.roll ?? 0;
    }
    const rate = yawDelta(track.yaw, yaw) / delta;
    // Positive yaw turns the bow left, so the left (-Z) side dips: negative roll about the bow.
    const target = Math.max(-MAX_BANK, Math.min(MAX_BANK, -rate * BANK_PER_RATE));
    track.roll += (target - track.roll) * (1 - Math.exp(-delta / BANK_TAU));
    track.yaw = yaw;
    return track.roll;
  }
}
