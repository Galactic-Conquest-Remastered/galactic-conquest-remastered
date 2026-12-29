// Tilted map camera: wheel zoom, drag pan clamped to the map, eased focus on selection.
import { useEffect, useRef, useState, type RefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { MathUtils, PerspectiveCamera } from "three";
import { cameraZoom } from "./sceneShared";
import {
  applyBattleShot,
  cameraStillMoving,
  clampCameraGoal,
  stepTurnFocus,
  type CameraBounds,
  type CameraShot,
  type CameraTurnTarget,
} from "./scene/CameraFraming.js";

export type MapBounds = CameraBounds;

/** Live turn-resolution camera focus driven per-frame by moving or newly purchased fleets. */
export type TurnFocusTarget = CameraTurnTarget;

const MIN_DIST = 3.5;
/** Max zoom-out for the classic map; bigger maps pass a larger `maxDist`. */
export const MAX_DIST = 180;
const START_DIST = 62;
const MID_DIST = 50;
const PITCH_NEAR = MathUtils.degToRad(38);
const PITCH_MID = MathUtils.degToRad(48);
const PITCH_FAR = MathUtils.degToRad(62);
const PAN_DAMP = 6;
const ZOOM_DAMP = 7;
const ZOOM_SPEED = 0.0012;

type CameraRigProps = {
  bounds: MapBounds;
  homeX: number;
  homeZ: number;
  defaultZoom?: number;
  focusId: string | null;
  focusX: number;
  focusZ: number;
  planetHoverRef: RefObject<string | null>;
  turnFocusRef?: RefObject<TurnFocusTarget>;
  /** Where the camera pans once turn focus ends (the viewer's own ship); null leaves it on the last shot. */
  returnTo?: { x: number; z: number } | null;
  /** True while a battle is live: turn focus ends without panning home or restoring zoom, so the camera stays on it. */
  holdFocus?: boolean;
  /** The live battle's world, with the planet id as `key`; the camera pans to it whenever a new battle goes live. */
  battle?: (CameraShot & { key: string }) | null;
  /** Opening shot (the viewer's own ship); applied once on first sight unless the player already moved the camera. */
  start?: CameraShot | null;
  /** Farthest zoom-out; grows with the galaxy so large maps still fit on screen. */
  maxDist?: number;
  /** Player-asked shot (a toast's Go to); each new `key` pans and zooms onto it. */
  goTo?: (CameraShot & { key: string }) | null;
};

type RigState = {
  x: number;
  z: number;
  gx: number;
  gz: number;
  dist: number;
  goalDist: number;
  wasTurnFocus: boolean;
  savedGoalDist: number | null;
  drag: number;
  arm: number;
  lastX: number;
  lastY: number;
};

// Camera pitch for a zoom distance: flatter when zoomed in, near top-down when far out.
function pitchFor(dist: number, maxDist: number): number {
  if (dist <= MID_DIST) return MathUtils.lerp(PITCH_NEAR, PITCH_MID, MathUtils.clamp((dist - MIN_DIST) / (MID_DIST - MIN_DIST), 0, 1));
  return MathUtils.lerp(PITCH_MID, PITCH_FAR, MathUtils.clamp((dist - MID_DIST) / (maxDist - MID_DIST), 0, 1));
}

// Drives the R3F camera from wheel/drag input with damping.
export function CameraRig({
  bounds,
  homeX,
  homeZ,
  defaultZoom = START_DIST,
  focusId,
  focusX,
  focusZ,
  planetHoverRef,
  turnFocusRef,
  returnTo = null,
  start = null,
  holdFocus = false,
  battle = null,
  maxDist = MAX_DIST,
  goTo = null,
}: CameraRigProps) {
  const maxDistRef = useRef(maxDist);
  maxDistRef.current = maxDist;
  const holdRef = useRef(holdFocus);
  holdRef.current = holdFocus;
  const returnRef = useRef(returnTo);
  returnRef.current = returnTo;
  // Set once the opening shot has run or the player has taken the camera.
  const startDone = useRef(false);
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  const boundsRef = useRef(bounds);
  const initialZoom = MathUtils.clamp(defaultZoom, MIN_DIST, maxDist);
  const [rig] = useState<RigState>(() => ({
    x: homeX,
    z: homeZ,
    gx: homeX,
    gz: homeZ,
    dist: initialZoom,
    goalDist: initialZoom,
    wasTurnFocus: false,
    savedGoalDist: null,
    drag: -1,
    arm: -1,
    lastX: 0,
    lastY: 0,
  }));

  useEffect(() => {
    rig.goalDist = MathUtils.clamp(defaultZoom, MIN_DIST, maxDistRef.current);
  }, [defaultZoom, rig]);

  // Opens on the viewer's own ship, snapped (no pan from the map centre), once the ship is known.
  useEffect(() => {
    if (!start || startDone.current || rig.wasTurnFocus) return;
    startDone.current = true;
    rig.dist = rig.goalDist = MathUtils.clamp(start.dist, MIN_DIST, maxDistRef.current);
    rig.x = rig.gx = start.x;
    rig.z = rig.gz = start.z;
    clampCameraGoal(rig, boundsRef.current);
    rig.x = rig.gx;
    rig.z = rig.gz;
  }, [start, rig]);

  // A battle going live pulls the camera onto its world, whether it is revealed before or after the turn shots end.
  const battleRef = useRef(battle);
  battleRef.current = battle;
  const battleKey = battle?.key ?? null;
  useEffect(() => {
    const shot = battleRef.current;
    if (!shot) return;
    applyBattleShot(rig, shot, boundsRef.current, MIN_DIST, maxDistRef.current);
  }, [battleKey, rig]);

  // A shrinking map pulls an over-far zoom back inside the new limit.
  useEffect(() => {
    rig.goalDist = Math.min(rig.goalDist, maxDist);
  }, [maxDist, rig]);

  useEffect(() => {
    boundsRef.current = bounds;
    clampCameraGoal(rig, bounds);
  }, [bounds, rig]);

  useEffect(() => {
    if (focusId === null) return;
    rig.gx = focusX;
    rig.gz = focusZ;
    clampCameraGoal(rig, boundsRef.current);
  }, [focusId, focusX, focusZ, rig]);

  // Go to: declared after the selection focus so it wins when both change in one commit.
  const goToRef = useRef(goTo);
  goToRef.current = goTo;
  const goToKey = goTo?.key ?? null;
  useEffect(() => {
    const shot = goToRef.current;
    if (!shot) return;
    startDone.current = true;
    rig.gx = shot.x;
    rig.gz = shot.z;
    clampCameraGoal(rig, boundsRef.current);
    rig.goalDist = MathUtils.clamp(shot.dist, MIN_DIST, maxDistRef.current);
  }, [goToKey, rig]);

  useEffect(() => {
    const el = gl.domElement;

    // Zooms toward or away from the plane.
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      startDone.current = true;
      rig.wasTurnFocus = false;
      rig.savedGoalDist = null;
      rig.goalDist = MathUtils.clamp(rig.goalDist * Math.exp(e.deltaY * ZOOM_SPEED), MIN_DIST, maxDistRef.current);
    };

    // Arms a pan. Left-click waits until the pointer actually moves so a planet click still lands.
    const onDown = (e: PointerEvent) => {
      const pan =
        e.button === 1 ||
        (e.button === 2 && planetHoverRef.current === null) ||
        (e.button === 0 && planetHoverRef.current === null);
      if (!pan) return;
      startDone.current = true;
      rig.wasTurnFocus = false;
      rig.arm = e.pointerId;
      rig.lastX = e.clientX;
      rig.lastY = e.clientY;
      if (e.button !== 0) {
        rig.drag = e.pointerId;
        el.setPointerCapture(e.pointerId);
      }
    };

    // Moves the goal so the plane follows the cursor.
    const onMove = (e: PointerEvent) => {
      if (rig.drag < 0 && e.pointerId === rig.arm) {
        const dx = e.clientX - rig.lastX;
        const dy = e.clientY - rig.lastY;
        if (dx * dx + dy * dy < 16) return;
        rig.drag = e.pointerId;
        el.setPointerCapture(e.pointerId);
      }
      if (e.pointerId !== rig.drag) return;
      const dx = e.clientX - rig.lastX;
      const dy = e.clientY - rig.lastY;
      rig.lastX = e.clientX;
      rig.lastY = e.clientY;
      const fov = camera instanceof PerspectiveCamera ? camera.fov : 40;
      const perPixel = (2 * rig.dist * Math.tan(MathUtils.degToRad(fov / 2))) / Math.max(1, el.clientHeight);
      rig.gx -= dx * perPixel;
      rig.gz -= (dy * perPixel) / Math.sin(pitchFor(rig.dist, maxDistRef.current));
      clampCameraGoal(rig, boundsRef.current);
    };

    // Ends the pan.
    const onUp = (e: PointerEvent) => {
      if (e.pointerId !== rig.drag && e.pointerId !== rig.arm) return;
      rig.drag = -1;
      rig.arm = -1;
      if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    };

    // Suppresses the context menu so right-drag can pan.
    const onContext = (e: MouseEvent) => e.preventDefault();

    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointercancel", onUp);
    el.addEventListener("contextmenu", onContext);
    return () => {
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointercancel", onUp);
      el.removeEventListener("contextmenu", onContext);
    };
  }, [gl, camera, rig, planetHoverRef]);

  useFrame((_, dt) => {
    const step = Math.min(dt, 0.1);
    const panDamp = stepTurnFocus(
      rig,
      turnFocusRef?.current,
      holdRef.current,
      returnRef.current,
      boundsRef.current,
      MIN_DIST,
      maxDistRef.current,
      PAN_DAMP,
    );
    const k = 1 - Math.exp(-panDamp * step);
    rig.x += (rig.gx - rig.x) * k;
    rig.z += (rig.gz - rig.z) * k;
    rig.dist += (rig.goalDist - rig.dist) * (1 - Math.exp(-ZOOM_DAMP * step));
    cameraZoom.dist = rig.dist;
    cameraZoom.moving = cameraStillMoving(rig);
    const pitch = pitchFor(rig.dist, maxDistRef.current);
    camera.position.set(rig.x, rig.dist * Math.sin(pitch), rig.z + rig.dist * Math.cos(pitch));
    camera.lookAt(rig.x, 0, rig.z);
  });

  return null;
}
