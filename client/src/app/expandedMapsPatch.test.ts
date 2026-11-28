// Checks the expanded maps toggle: on keeps the matchup, off moves a cross-era matchup to a same-era preset.
import { describe, expect, it } from "vitest";
import { expandedMapsPatch } from "./expandedMapsPatch.js";

describe("expandedMapsPatch", () => {
  it("turns expanded maps on without touching the matchup", () => {
    expect(expandedMapsPatch({ a: "galactic-empire", b: "separatist-alliance" }, true)).toEqual({ expandedMaps: true });
  });

  it("keeps a same-era matchup when expanded maps turn off", () => {
    expect(expandedMapsPatch({ a: "resistance", b: "first-order" }, false)).toEqual({ expandedMaps: false });
  });

  it("moves a cross-era matchup to the same-era preset of its first faction, keeping that faction on side a", () => {
    expect(expandedMapsPatch({ a: "galactic-empire", b: "separatist-alliance" }, false)).toEqual({
      expandedMaps: false,
      factions: { a: "galactic-empire", b: "rebel-alliance" },
    });
  });
});
