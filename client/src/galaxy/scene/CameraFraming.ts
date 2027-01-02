// Pure camera shot math for the galaxy map: where and how close the camera opens on the viewer's own ship.
import { MathUtils } from "three";
import { ShipLayout } from "./ShipLayout.js";

/** Camera zoom distance of the opening shot, for a hull beside a standard world (closer than the 28 turn shots so the ship reads). */
export const START_FOCUS_DIST = 20;

/** A camera shot: the ground point the camera looks at and its zoom distance. */
export type CameraShot = { x: number; z: number; dist: number };

/** Map pan limits used by the camera rig. */
export type CameraBounds = { minX: number; maxX: number; minZ: number; maxZ: number };

/** Mutable focus state shared between turn-animation tracking and battle reveal. */
export type CameraFocusState = {
  gx: number;
  gz: number;
  goalDist: number;
  wasTurnFocus: boolean;
  savedGoalDist: number | null;
};

/** Live turn-resolution camera target passed from fleet/FX frame loops. */
export type CameraTurnTarget = {
  active: boolean;
  x: number;
  z: number;
  dist: number;
  fast?: boolean;
};

/** Opening shot on a ship anchor (`extent` is half the hull length), sized so the hull reads the same in any galaxy. */
export function startShot(anchor: { x: number; z: number; extent: number }): CameraShot {
  return {
    x: anchor.x,
    z: anchor.z,
    dist: ShipLayout.instance.focusDistance(START_FOCUS_DIST, anchor.extent * 2),
  };
}

/** True while a Kyber battle is starting, live or failed to launch: the camera stays on it instead of returning to our ship. */
export function battleHoldsCamera(battle: { kind: string }): boolean {
  return battle.kind === "starting" || battle.kind === "ready" || battle.kind === "failed";
}

/** Opening shot on a battle's world, framed like a hull parked beside it. */
export function battleShot(planet: { x: number; z: number; radius: number }): CameraShot {
  return {
    x: planet.x,
    z: planet.z,
    dist: ShipLayout.instance.focusDistance(START_FOCUS_DIST, ShipLayout.instance.shipLength(planet)),
  };
}

/** Clamps the camera goal inside the map bounds. */
export function clampCameraGoal(state: Pick<CameraFocusState, "gx" | "gz">, bounds: CameraBounds): void {
  state.gx = MathUtils.clamp(state.gx, bounds.minX, bounds.maxX);
  state.gz = MathUtils.clamp(state.gz, bounds.minZ, bounds.maxZ);
}

// The camera counts as still travelling while this share of its height is left to zoom or pan.
const SETTLED_SHARE = 0.1;

/** True while the camera is visibly zooming or panning toward its goal. */
export function cameraStillMoving(state: { x: number; z: number; gx: number; gz: number; dist: number; goalDist: number }): boolean {
  const left = Math.max(Math.abs(state.goalDist - state.dist), Math.hypot(state.gx - state.x, state.gz - state.z));
  return left > state.dist * SETTLED_SHARE;
}

/** Updates focus goal for turn animations and returns home only when no live battle holds the camera. */
export function stepTurnFocus(
  state: CameraFocusState,
  tf: CameraTurnTarget | undefined,
  holdFocus: boolean,
  returnTo: { x: number; z: number } | null,
  bounds: CameraBounds,
  minDist: number,
  maxDist: number,
  baseDamp: number,
): number {
  if (tf?.active) {
    if (!state.wasTurnFocus) {
      state.wasTurnFocus = true;
      state.savedGoalDist = state.goalDist;
    }
    state.gx = tf.x;
    state.gz = tf.z;
    clampCameraGoal(state, bounds);
    state.goalDist = MathUtils.clamp(tf.dist, minDist, maxDist);
    return tf.fast ? 8.5 : baseDamp;
  }
  if (state.wasTurnFocus && !holdFocus) {
    state.wasTurnFocus = false;
    if (returnTo) {
      state.gx = returnTo.x;
      state.gz = returnTo.z;
      clampCameraGoal(state, bounds);
    }
    if (state.savedGoalDist !== null) {
      state.goalDist = state.savedGoalDist;
      state.savedGoalDist = null;
    }
  }
  return baseDamp;
}

/** Moves the camera goal onto a newly live battle without re-zooming when already close. */
export function applyBattleShot(
  state: CameraFocusState,
  shot: CameraShot,
  bounds: CameraBounds,
  minDist: number,
  maxDist: number,
): void {
  state.gx = shot.x;
  state.gz = shot.z;
  clampCameraGoal(state, bounds);
  if (state.goalDist > shot.dist * 1.5) state.goalDist = MathUtils.clamp(shot.dist, minDist, maxDist);
  if (state.savedGoalDist !== null) state.savedGoalDist = Math.min(state.savedGoalDist, state.goalDist);
}
