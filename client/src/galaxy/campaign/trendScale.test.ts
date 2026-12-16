// Axis tops, tick choice and paths of the Campaign tab's History graph.
import { describe, expect, it } from "vitest";
import { linePath, nearestIndex, turnTickIndexes, valueAxis, xAt, yAt } from "./trendScale.js";

const BOX = { left: 0, top: 0, width: 100, height: 100 };

describe("trend scale", () => {
  it("tops a value axis at a 1-2-5 step covering the peak", () => {
    expect(valueAxis(6000, false)).toEqual({ max: 6000, ticks: [0, 2000, 4000, 6000] });
    expect(valueAxis(3190, false).max).toBe(4000);
    expect(valueAxis(0, false).max).toBe(10);
    expect(valueAxis(3, true)).toEqual({ max: 3, ticks: [0, 1, 2, 3] });
  });

  it("labels every turn when few and an even spread ending on the last turn when many", () => {
    expect(turnTickIndexes(3)).toEqual([0, 1, 2]);
    const many = turnTickIndexes(40);
    expect(many.length).toBeLessThanOrEqual(10);
    expect(many[0]).toBe(0);
    expect(many[many.length - 1]).toBe(39);
  });

  it("places points and draws a straight line through them", () => {
    expect(xAt(0, 1, BOX)).toBe(50);
    expect(yAt(5, 10, BOX)).toBe(50);
    expect(linePath([0, 10], 10, BOX)).toBe("M0,100L100,0");
    expect(nearestIndex(70, 3, BOX)).toBe(1);
  });
});
