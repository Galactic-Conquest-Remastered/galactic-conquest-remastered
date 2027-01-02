// Opening shot: centers on the ship and scales zoom with hull size.
import { describe, expect, it } from "vitest";
import {
  START_FOCUS_DIST,
  applyBattleShot,
  battleHoldsCamera,
  battleShot,
  cameraStillMoving,
  startShot,
  stepTurnFocus,
  type CameraBounds,
  type CameraFocusState,
} from "./CameraFraming.js";
import { ShipLayout } from "./ShipLayout.js";

describe("startShot", () => {
  it("looks at the ship", () => {
    const shot = startShot({ x: 4, z: -7, extent: 0.3 });
    expect(shot.x).toBe(4);
    expect(shot.z).toBe(-7);
  });

  it("uses the base distance for a hull beside a standard world", () => {
    const standard = ShipLayout.instance.shipLength({ radius: 0.6 });
    expect(startShot({ x: 0, z: 0, extent: standard / 2 }).dist).toBeCloseTo(START_FOCUS_DIST);
  });

  it("zooms closer on a small hull so it keeps its on-screen size", () => {
    const standard = ShipLayout.instance.shipLength({ radius: 0.6 });
    const small = startShot({ x: 0, z: 0, extent: standard * 0.2 }).dist;
    expect(small).toBeCloseTo(START_FOCUS_DIST * 0.4);
  });
});

describe("battle focus", () => {
  it("holds the camera only while a battle is starting, ready or failed", () => {
    for (const kind of ["starting", "ready", "failed"]) expect(battleHoldsCamera({ kind })).toBe(true);
    for (const kind of ["idle", "ended"]) expect(battleHoldsCamera({ kind })).toBe(false);
  });

  it("opens on the battle world", () => {
    const shot = battleShot({ x: 3, z: 5, radius: 0.6 });
    expect(shot.x).toBe(3);
    expect(shot.z).toBe(5);
    expect(shot.dist).toBeCloseTo(START_FOCUS_DIST);
  });

  it("holds zoom when turn focus ends into a live battle and only updates position", () => {
    const bounds: CameraBounds = { minX: -100, maxX: 100, minZ: -100, maxZ: 100 };
    const state: CameraFocusState = { gx: 0, gz: 0, goalDist: 62, wasTurnFocus: false, savedGoalDist: null };
    const shipDist = ShipLayout.instance.focusDistance(28, ShipLayout.instance.shipLength({ radius: 0.6 }));

    // Ship moves to battle world: camera saves pre-turn zoom and zooms in on the hull.
    stepTurnFocus(state, { active: true, x: 14, z: 8, dist: shipDist }, true, { x: -20, z: -10 }, bounds, 3.5, 180, 6);
    expect(state.goalDist).toBeCloseTo(28);
    expect(state.savedGoalDist).toBe(62);

    // Move finishes before React commits the battle banner; holdFocus from live state prevents unzooming.
    stepTurnFocus(state, { active: false, x: 14, z: 8, dist: shipDist }, true, { x: -20, z: -10 }, bounds, 3.5, 180, 6);
    expect(state.goalDist).toBeCloseTo(28);
    expect(state.gx).toBe(14);
    expect(state.gz).toBe(8);

    // Battle reveal moves the camera to the planet center without zooming out or back in.
    applyBattleShot(state, battleShot({ x: 12, z: 6, radius: 0.6 }), bounds, 3.5, 180);
    expect(state.gx).toBe(12);
    expect(state.gz).toBe(6);
    expect(state.goalDist).toBeCloseTo(28);
  });

  it("restores pre-turn zoom and pans home when no battle holds focus", () => {
    const bounds: CameraBounds = { minX: -100, maxX: 100, minZ: -100, maxZ: 100 };
    const state: CameraFocusState = { gx: 0, gz: 0, goalDist: 62, wasTurnFocus: false, savedGoalDist: null };

    stepTurnFocus(state, { active: true, x: 14, z: 8, dist: 28 }, false, { x: -20, z: -10 }, bounds, 3.5, 180, 6);
    stepTurnFocus(state, { active: false, x: 14, z: 8, dist: 28 }, false, { x: -20, z: -10 }, bounds, 3.5, 180, 6);

    expect(state.goalDist).toBe(62);
    expect(state.gx).toBe(-20);
    expect(state.gz).toBe(-10);
    expect(state.wasTurnFocus).toBe(false);
    expect(state.savedGoalDist).toBeNull();
  });
});

describe("cameraStillMoving", () => {
  const still = { x: 0, z: 0, gx: 0, gz: 0, dist: 10, goalDist: 10 };

  it("is true during a zoom or a pan and false once nearly there", () => {
    expect(cameraStillMoving({ ...still, goalDist: 3.5 })).toBe(true);
    expect(cameraStillMoving({ ...still, gx: 8 })).toBe(true);
    expect(cameraStillMoving({ ...still, goalDist: 9.5, gz: 0.5 })).toBe(false);
  });
});
