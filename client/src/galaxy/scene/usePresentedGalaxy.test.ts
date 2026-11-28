// serverHolding: the server-authoritative backstop that keeps the new turn/battle state hidden
// until the view's motionUntil passes, unless MotionGate queued that playback itself.
import { describe, expect, it } from "vitest";
import { ServerClock } from "../../net/ServerClock.js";
import { MotionGate } from "./MotionGate.js";
import { serverHolding } from "./usePresentedGalaxy.js";
import type { GalaxyViewState } from "../model/types.js";

function viewWithMotionUntil(motionUntil: number): GalaxyViewState {
  return { motionUntil } as GalaxyViewState;
}

describe("serverHolding", () => {
  it("holds while motionUntil is still in the future on the server clock", () => {
    ServerClock.instance.noteServerNow(1_000_000);
    expect(serverHolding(viewWithMotionUntil(1_000_000 + 2000))).toBe(true);
  });

  it("does not hold once motionUntil has passed", () => {
    ServerClock.instance.noteServerNow(1_000_000);
    expect(serverHolding(viewWithMotionUntil(1_000_000 - 1))).toBe(false);
  });

  it("does not hold when motionUntil is 0 (no pending animation) or the view is missing", () => {
    ServerClock.instance.noteServerNow(1_000_000);
    expect(serverHolding(viewWithMotionUntil(0))).toBe(false);
    expect(serverHolding(undefined)).toBe(false);
  });

  it("does not hold for playback the gate already queued itself", () => {
    ServerClock.instance.noteServerNow(1_000_000);
    const gate = MotionGate.instance;
    gate.reset();
    gate.ingest([{ id: "1", side: "a", planetId: "hoth" }], "a", 0, { turn: 2, phase: "planning", motionUntil: 0 });
    gate.ingest([{ id: "1", side: "a", planetId: "naboo" }], "a", 0, { turn: 2, phase: "resolving", motionUntil: 1_013_000 });
    expect(serverHolding(viewWithMotionUntil(1_013_000))).toBe(false);
    expect(serverHolding(viewWithMotionUntil(1_020_000))).toBe(true);
    gate.reset();
  });
});
