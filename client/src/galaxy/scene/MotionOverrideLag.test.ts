// The frame-time gate (ticked in the render loop) runs ahead of the React snapshot it overrides: a hull or
// capture that just finished must draw its end state on a stale snapshot, never pop back to the old one.
import { afterEach, describe, expect, it } from "vitest";
import { MOTION_MS_PER_CAPTURE, MOTION_MS_PER_DESTROY } from "../../net/wire/playback.js";
import type { BattleLastResultView, GalaxyViewState } from "../model/types.js";
import { MotionGate, type ShipSpot } from "./MotionGate.js";
import { withMotionOverrides, type OverrideCache } from "./usePresentedGalaxy.js";

const A1: ShipSpot = { id: "1", side: "a", planetId: "sullust" };
const B1: ShipSpot = { id: "1", side: "b", planetId: "kuat" };
const RESULT = { planetId: "sullust" } as BattleLastResultView;

/** Minimal live view: the listed hulls and planets, nothing else the overrides read. */
function view(ships: ShipSpot[], planets: Array<{ id: string; owner: "a" | "b" | null }>): GalaxyViewState {
  const side = (s: "a" | "b") => ({
    side: s,
    ships: ships.filter((ship) => ship.side === s).map((ship) => ({ id: ship.id, planetId: ship.planetId, destroyed: false })),
  });
  return { fleets: [side("a"), side("b")], planets } as unknown as GalaxyViewState;
}

/** Fresh memo per call so identity caching never hides a changed override. */
function cache(): OverrideCache {
  return { src: null, sig: "", out: null };
}

describe("motion overrides vs. a stale snapshot", () => {
  afterEach(() => {
    MotionGate.instance.reset();
  });

  it("keeps a spent ghost hull hidden on the snapshot that still lists it", () => {
    const gate = MotionGate.instance;
    gate.reset();
    const t0 = performance.now();
    gate.ingest([A1, B1], "b", t0, { turn: 2, phase: "resolving", destructions: [] });
    // A's hull is lost defending Sullust; the server already removed it, so only the gate still knows it.
    gate.ingest([B1], "b", t0, {
      turn: 2,
      phase: "resolving",
      destructions: [{ seq: 1, side: "a", fleetId: "1", planetId: "sullust", actorSide: "b" }],
      historyCount: 1,
      lastResult: RESULT,
    });
    const live = view([B1], [{ id: "sullust", owner: "a" }]);
    const presented = withMotionOverrides(live, cache());
    const ghostRow = presented.fleets[0]!.ships.find((ship) => ship.id === "1");
    expect(ghostRow?.ghost).toBe(true);
    expect(gate.isHullGone("a", "1", true)).toBe(false);

    // The blast ends inside a render-loop tick; the result gate is up, React has not re-rendered yet.
    gate.tick(t0 + MOTION_MS_PER_DESTROY + 1);
    expect(gate.pendingResultGate()?.historyCount).toBe(1);
    // The cause: the active-blast check alone no longer hides the stale row, so the hull popped back.
    expect(gate.isDestroyHidden("a", "1")).toBe(false);
    expect(gate.hasGhost("a", "1")).toBe(false);
    expect(gate.isHullGone("a", "1", true)).toBe(true);
    // A real (non-ghost) hull with the same id, e.g. a later regen, is not hidden by this.
    expect(gate.isHullGone("a", "1", false)).toBe(false);
    // The next snapshot React builds no longer has the row at all.
    expect(withMotionOverrides(live, cache()).fleets[0]!.ships.some((ship) => ship.id === "1")).toBe(false);
  });

  it("holds a finished capture's new owner on the snapshot that still shows the old one", () => {
    const gate = MotionGate.instance;
    gate.reset();
    const t0 = performance.now();
    gate.ingest([A1, B1], "b", t0, { turn: 2, phase: "resolving", destructions: [], captures: [] });
    gate.ingest([B1], "b", t0, {
      turn: 2,
      phase: "resolving",
      destructions: [],
      captures: [{ seq: 1, planetId: "sullust", fromSide: "a", toSide: "b", actorSide: "b" }],
      historyCount: 1,
      lastResult: RESULT,
    });
    const presented = withMotionOverrides(view([B1], [{ id: "sullust", owner: "b" }]), cache());
    const planet = presented.planets[0]!;
    expect(planet.owner).toBe("a");
    expect(planet.ownerAfterCapture).toBe("b");
    expect(gate.isCaptureSettled("sullust", true)).toBe(false);

    gate.tick(t0 + MOTION_MS_PER_CAPTURE + 1);
    expect(gate.pendingResultGate()?.historyCount).toBe(1);
    expect(gate.isCaptureSettled("sullust", planet.ownerAfterCapture !== undefined)).toBe(true);
    // A snapshot without the override (React caught up) is not treated as a held capture.
    expect(gate.isCaptureSettled("sullust", false)).toBe(false);
  });
});
