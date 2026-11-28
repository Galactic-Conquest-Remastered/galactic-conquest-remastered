// Frame cadence under a cap on faster displays.
import { describe, expect, it } from "vitest";
import { FramePacer } from "./FramePacer.js";

/** Counts the frames a pacer draws over `seconds` of display refreshes at `hz`. */
function drawnFrames(fps: number, hz: number, seconds: number): number {
  const pacer = new FramePacer(fps);
  let drawn = 0;
  for (let i = 0; i < hz * seconds; i++) {
    const now = (i * 1000) / hz;
    if (!pacer.isDue(now)) continue;
    pacer.markDrawn(now);
    drawn += 1;
  }
  return drawn;
}

describe("FramePacer", () => {
  it("draws every other refresh for 60 on 120 Hz", () => {
    expect(drawnFrames(60, 120, 2)).toBe(120);
  });

  it("averages the cap on a refresh rate it does not divide", () => {
    expect(drawnFrames(60, 144, 2)).toBeGreaterThanOrEqual(119);
    expect(drawnFrames(60, 144, 2)).toBeLessThanOrEqual(121);
  });

  it("restarts the cadence after a stall instead of bursting", () => {
    const pacer = new FramePacer(30);
    pacer.markDrawn(0);
    expect(pacer.isDue(1000)).toBe(true);
    pacer.markDrawn(1000);
    expect(pacer.isDue(1010)).toBe(false);
  });
});
