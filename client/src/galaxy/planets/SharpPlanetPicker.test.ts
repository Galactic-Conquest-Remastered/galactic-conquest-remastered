// Which map planet gets a sharp bake, at which scale, as planets grow and shrink on screen.
import { describe, expect, it } from "vitest";
import { SharpPlanetPicker } from "./SharpPlanetPicker";

describe("SharpPlanetPicker", () => {
  it("turns a planet sharp past 500 px and back off only below 380 px", () => {
    const picker = new SharpPlanetPicker();
    expect(picker.report("a", 499)).toBeUndefined();
    expect(picker.report("a", 500)).toBe(1);
    expect(picker.report("a", 400)).toBe(1);
    expect(picker.report("a", 379)).toBeUndefined();
  });

  it("steps up to 1.5x past 1200 px and back down to 1x below 1000 px", () => {
    const picker = new SharpPlanetPicker();
    expect(picker.report("a", 1199)).toBe(1);
    expect(picker.report("a", 1200)).toBe(1.5);
    expect(picker.report("a", 1050)).toBe(1.5);
    expect(picker.report("a", 999)).toBe(1);
  });

  it("keeps one sharp planet and hands over only to a clearly larger one", () => {
    const picker = new SharpPlanetPicker();
    expect(picker.report("a", 600)).toBe(1);
    expect(picker.report("b", 700)).toBeUndefined();
    expect(picker.report("b", 760)).toBe(1);
    expect(picker.report("a", 600)).toBeUndefined();
  });

  it("frees the choice when the sharp planet leaves the map", () => {
    const picker = new SharpPlanetPicker();
    picker.report("a", 900);
    picker.remove("a");
    expect(picker.report("b", 600)).toBe(1);
  });
});
