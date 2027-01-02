// The sharp-bake budget: it shrinks when baking slows frames and grows back when it does not.
import { describe, expect, it } from "vitest";
import { BakePacer, MAX_BUDGET, MIN_BUDGET } from "./BakePacer";

/** Runs frames of the given lengths, baking in each when `bake` is set, and returns the last budget taken. */
function run(pacer: BakePacer, clock: { ms: number }, lengths: number[], bake: boolean): number {
  let budget = 0;
  for (const length of lengths) {
    clock.ms += length;
    pacer.tick(clock.ms);
    if (bake) budget = pacer.take();
  }
  return budget;
}

const frames = (ms: number, count: number) => new Array<number>(count).fill(ms);

describe("BakePacer", () => {
  it("grows to the full budget while baking frames stay as quick as usual", () => {
    const pacer = new BakePacer();
    const clock = { ms: 0 };
    run(pacer, clock, frames(16, 10), false);
    expect(run(pacer, clock, frames(17, 20), true)).toBe(MAX_BUDGET);
  });

  it("drops to the smallest budget when baking slows frames, and recovers", () => {
    const pacer = new BakePacer();
    const clock = { ms: 0 };
    run(pacer, clock, frames(16, 10), false);
    run(pacer, clock, frames(16, 20), true);
    expect(run(pacer, clock, frames(50, 6), true)).toBe(MIN_BUDGET);
    expect(run(pacer, clock, frames(16, 20), true)).toBe(MAX_BUDGET);
  });

  it("judges a slow machine against its own usual frame, not a fixed rate", () => {
    const pacer = new BakePacer();
    const clock = { ms: 0 };
    run(pacer, clock, frames(33, 10), false);
    expect(run(pacer, clock, frames(34, 20), true)).toBe(MAX_BUDGET);
  });

  it("counts a frame once however many planets report it", () => {
    const pacer = new BakePacer();
    pacer.tick(16);
    pacer.tick(32);
    const before = pacer.take();
    pacer.tick(32);
    expect(pacer.take()).toBe(before);
  });
});
