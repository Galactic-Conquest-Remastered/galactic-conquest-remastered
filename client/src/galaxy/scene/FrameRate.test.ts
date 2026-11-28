// Frame rate averaging and readout text.
import { describe, expect, it } from "vitest";
import { FrameRateMeter, frameRateText } from "./FrameRate.js";

describe("FrameRateMeter", () => {
  it("holds back until half a second of frames is in", () => {
    const meter = new FrameRateMeter();
    expect(meter.sample(0.1).isNothing).toBe(true);
  });

  it("averages the window, then starts a fresh one", () => {
    const meter = new FrameRateMeter();
    let last = meter.sample(0.25);
    last = meter.sample(0.25);
    expect(last.isJust && last.value.fps).toBeCloseTo(4);
    expect(last.isJust && last.value.frameMs).toBeCloseTo(250);
    expect(meter.sample(0.1).isNothing).toBe(true);
  });
});

describe("frameRateText", () => {
  it("rounds fps and keeps one decimal of frame time", () => {
    expect(frameRateText({ fps: 143.6, frameMs: 6.964 })).toEqual({ fps: "144 FPS", frameMs: "7.0 MS" });
  });
});
