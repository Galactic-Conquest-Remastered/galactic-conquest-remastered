// Ship UI (plan tag and Move/Cancel) keeps its size up close and shrinks gently as the camera pulls back.
import { describe, expect, it } from "vitest";
import { LABEL_FADE_START, labelZoomScale, shipUiZoomScale } from "./sceneShared.js";

describe("shipUiZoomScale", () => {
  it("keeps the tuned size up close", () => {
    expect(shipUiZoomScale(5)).toBe(1);
    expect(shipUiZoomScale(24)).toBe(1);
  });

  it("shrinks with distance, never past 0.7, and stays above other labels", () => {
    expect(shipUiZoomScale(40)).toBeLessThan(1);
    expect(shipUiZoomScale(40)).toBeGreaterThan(0.7);
    expect(shipUiZoomScale(LABEL_FADE_START)).toBeCloseTo(0.7, 5);
    expect(shipUiZoomScale(180)).toBeCloseTo(0.7, 5);
    expect(shipUiZoomScale(60)).toBeGreaterThan(labelZoomScale(60));
  });
});
