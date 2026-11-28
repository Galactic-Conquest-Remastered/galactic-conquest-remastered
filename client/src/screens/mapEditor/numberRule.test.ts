// Tests commit-time parsing for map editor number fields.
import { describe, expect, it } from "vitest";
import { commitNumber } from "./numberRule";

describe("commitNumber", () => {
  it("reverts empty or unreadable text to the previous value", () => {
    expect(commitNumber("", 3, {})).toBe(3);
    expect(commitNumber("   ", 3, {})).toBe(3);
    expect(commitNumber("abc", 3, {})).toBe(3);
    expect(commitNumber("1.2.3", 3, {})).toBe(3);
  });

  it("keeps values with no upper bound", () => {
    expect(commitNumber("250", 1, { integer: true, min: 1 })).toBe(250);
    expect(commitNumber("12.5", 1, { min: 0 })).toBe(12.5);
  });

  it("clamps into inclusive bounds", () => {
    expect(commitNumber("150", 20, { integer: true, min: 1, max: 100 })).toBe(100);
    expect(commitNumber("0", 20, { integer: true, min: 1, max: 100 })).toBe(1);
    expect(commitNumber("-2", 1, { min: 0 })).toBe(0);
  });

  it("rounds integer fields and trims float noise on decimal fields", () => {
    expect(commitNumber("2.6", 1, { integer: true, min: 1 })).toBe(3);
    expect(commitNumber("0.30000000004", 1, {})).toBe(0.3);
  });

  it("reverts positive fields at or below zero", () => {
    expect(commitNumber("0", 0.25, { positive: true })).toBe(0.25);
    expect(commitNumber("-1", 0.25, { positive: true })).toBe(0.25);
    expect(commitNumber("0.00001", 0.25, { positive: true })).toBe(0.25);
    expect(commitNumber("7.5", 0.25, { positive: true })).toBe(7.5);
  });
});
