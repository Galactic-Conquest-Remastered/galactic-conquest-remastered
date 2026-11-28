// Tests the jump sound cues: one enter, one exit, and an inside loop that always gets closed.
import { describe, expect, it } from "vitest";
import { HyperspaceSoundCues, type HyperspaceSink, type JumpSample } from "./HyperspaceSound.js";
import { JUMP_PHASES } from "./HyperspaceJump.js";

/** Sink that logs each call and tracks how many inside loops are open. */
function recorder() {
  const calls: string[] = [];
  let open = 0;
  let maxOpen = 0;
  const sink: HyperspaceSink = {
    enter: (o) => calls.push(`enter@${o.toFixed(2)}`),
    startInside: () => {
      calls.push("start");
      open++;
      maxOpen = Math.max(maxOpen, open);
    },
    stopInside: () => {
      calls.push("stop");
      open = Math.max(0, open - 1);
    },
    exit: (o) => calls.push(`exit@${o.toFixed(2)}`),
    cancelEnter: () => calls.push("cancelEnter"),
  };
  return { sink, calls, open: () => open, maxOpen: () => maxOpen };
}

/** A launched-jump sample at move progress t. */
const at = (key: string, t: number): JumpSample => ({ key, launched: true, t, windup: 1 });

/** Feeds the cues a smooth jump from t0 to 1 in small steps. */
function run(cues: HyperspaceSoundCues, key: string, t0 = 0): void {
  for (let t = t0; t <= 1; t += 0.01) cues.update(at(key, t));
}

describe("HyperspaceSoundCues", () => {
  it("plays enter once, the loop only between entry and drop-out, and exit once", () => {
    const r = recorder();
    run(new HyperspaceSoundCues(r.sink), "a");
    expect(r.calls.filter((c) => c.startsWith("enter"))).toHaveLength(1);
    expect(r.calls.filter((c) => c.startsWith("exit"))).toHaveLength(1);
    expect(r.calls.filter((c) => c === "start")).toHaveLength(1);
    expect(r.calls.filter((c) => c === "stop")).toHaveLength(1);
    expect(r.open()).toBe(0);
    expect(r.calls.indexOf("start")).toBeLessThan(r.calls.findIndex((c) => c.startsWith("exit")) + 1);
  });

  it("does not play anything while the jump has not launched", () => {
    const r = recorder();
    const cues = new HyperspaceSoundCues(r.sink);
    for (let i = 0; i < 20; i++) cues.update(null);
    expect(r.calls).toEqual([]);
  });

  it("closes the loop when the jump is cancelled or skipped mid-hyperspace", () => {
    const r = recorder();
    const cues = new HyperspaceSoundCues(r.sink);
    cues.update(at("a", (JUMP_PHASES.entry + JUMP_PHASES.travel) / 2));
    expect(r.open()).toBe(1);
    cues.update(null);
    expect(r.open()).toBe(0);
  });

  it("closes the loop when the map unmounts", () => {
    const r = recorder();
    const cues = new HyperspaceSoundCues(r.sink);
    cues.update(at("a", (JUMP_PHASES.entry + JUMP_PHASES.travel) / 2));
    cues.stop();
    expect(r.open()).toBe(0);
    cues.stop();
    expect(r.calls.filter((c) => c === "stop")).toHaveLength(1);
  });

  it("never stacks loops when one jump replaces another in flight", () => {
    const r = recorder();
    const cues = new HyperspaceSoundCues(r.sink);
    const mid = (JUMP_PHASES.entry + JUMP_PHASES.travel) / 2;
    cues.update(at("a", mid));
    cues.update(at("b", mid));
    expect(r.maxOpen()).toBe(1);
    expect(r.open()).toBe(1);
    cues.update(null);
    expect(r.open()).toBe(0);
  });

  it("plays the cues again for a repeated jump after the gate went idle", () => {
    const r = recorder();
    const cues = new HyperspaceSoundCues(r.sink);
    run(cues, "a");
    cues.update(null);
    run(cues, "a");
    expect(r.calls.filter((c) => c.startsWith("enter"))).toHaveLength(2);
    expect(r.calls.filter((c) => c.startsWith("exit"))).toHaveLength(2);
    expect(r.open()).toBe(0);
  });

  it("joins a jump late: skips clips already past their end and offsets the rest", () => {
    const r = recorder();
    const cues = new HyperspaceSoundCues(r.sink);
    cues.update(at("a", 0.999));
    expect(r.calls).toEqual(["exit@1.42"]);
    cues.update(at("b", JUMP_PHASES.entry + 0.01));
    expect(r.calls.slice(1)).toEqual(["enter@1.85", "start"]);
    expect(r.open()).toBe(1);
  });

  it("starts the enter clip with the engine charge-up and does not restart it at launch", () => {
    const r = recorder();
    const cues = new HyperspaceSoundCues(r.sink);
    cues.update({ key: "a", launched: false, t: 0, windup: 0 });
    expect(r.calls).toEqual([]);
    cues.update({ key: "a", launched: false, t: 0, windup: 0.01 });
    expect(r.calls).toEqual([]);
    cues.update({ key: "a", launched: false, t: 0, windup: 0.5 });
    expect(r.calls).toEqual(["enter@0.35"]);
    cues.update({ key: "a", launched: false, t: 0, windup: 0.9 });
    cues.update(at("a", 0));
    expect(r.calls).toEqual(["enter@0.35"]);
  });

  it("puts the end of the enter clip on the entry flash", () => {
    const r = recorder();
    const cues = new HyperspaceSoundCues(r.sink);
    // Joined at the launch: 1.2 s after the wind-up began, so 0.95 s into the clip, whose last 1.1 s run past the flash.
    cues.update(at("a", 0));
    expect(r.calls).toEqual(["enter@0.95"]);
  });

  it("fades the enter clip out when the jump is dropped during the charge-up", () => {
    const r = recorder();
    const cues = new HyperspaceSoundCues(r.sink);
    cues.update({ key: "a", launched: false, t: 0, windup: 0.5 });
    cues.update(null);
    expect(r.calls).toEqual(["enter@0.35", "cancelEnter"]);
  });

  it("lets the enter clip play out once the hull has gone into hyperspace", () => {
    const r = recorder();
    run(new HyperspaceSoundCues(r.sink), "a");
    expect(r.calls).not.toContain("cancelEnter");
  });
});
