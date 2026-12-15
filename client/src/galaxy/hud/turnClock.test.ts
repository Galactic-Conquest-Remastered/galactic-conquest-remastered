// The turn bar fills by the share of the turn used, so a new snapshot mid-turn never restarts it.
import { describe, expect, it } from "vitest";
import { turnBarFill, turnMsLeft, turnUntimed } from "./turnClock.js";

describe("turn clock", () => {
  it("fills by the share of the whole turn used, not of the time left when a snapshot arrived", () => {
    const clock = { lengthSeconds: 60, deadlineMs: 100_000, pausedRemainingMs: null };
    expect(turnBarFill(clock, 40_000)).toBe(0);
    expect(turnBarFill(clock, 70_000)).toBe(0.5);
    expect(turnBarFill({ ...clock }, 70_000)).toBe(0.5);
    expect(turnBarFill(clock, 130_000)).toBe(1);
    expect(turnMsLeft(clock, 70_000)).toBe(30_000);
  });

  it("holds the remainder while paused and stays empty without a time limit", () => {
    const paused = { lengthSeconds: 60, deadlineMs: null, pausedRemainingMs: 15_000 };
    expect(turnMsLeft(paused, 1)).toBe(15_000);
    expect(turnMsLeft(paused, 999_999)).toBe(15_000);
    expect(turnBarFill(paused, 999_999)).toBe(0.75);
    const untimed = { lengthSeconds: 0, deadlineMs: null, pausedRemainingMs: null };
    expect([turnMsLeft(untimed, 5), turnBarFill(untimed, 5)]).toEqual([0, 0]);
    expect([turnUntimed(untimed), turnUntimed(paused)]).toEqual([true, false]);
  });
});
