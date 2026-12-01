// Checks per matchup EraLock and native-maps (IOI) compatibility of editor matches against the bundled tables.
import { describe, expect, it } from "vitest";
import { hasIncompatibleMatchup, matchCompatibility, nativeMapsCompatible } from "./eraLockCompat";

describe("matchCompatibility", () => {
  it("marks Rebels vs Empire incompatible on Kamino Supremacy (OT skip list)", () => {
    const rows = matchCompatibility("Kamino", "Supremacy");
    const ot = rows.find((r) => r.a.id === "rebel-alliance" && r.b.id === "galactic-empire");
    expect(ot?.compatible).toBe(false);
    expect(rows[0]).toBe(ot);
    expect(hasIncompatibleMatchup(rows)).toBe(true);
  });

  it("lists only the supported matchups, one per shipped EraLock", () => {
    const rows = matchCompatibility("Kamino", "Supremacy");
    expect(rows.map((r) => `${r.a.id}@${r.b.id}`)).toEqual([
      "rebel-alliance@galactic-empire",
      "galactic-republic@separatist-alliance",
      "resistance@first-order",
      "galactic-republic@galactic-empire",
      "galactic-republic@first-order",
      "galactic-empire@separatist-alliance",
    ]);
  });

  it("treats an unknown map as compatible everywhere", () => {
    expect(hasIncompatibleMatchup(matchCompatibility("Nowhere", "Supremacy"))).toBe(false);
    expect(nativeMapsCompatible("Nowhere", "Supremacy")).toBe(true);
  });
});

describe("nativeMapsCompatible", () => {
  it("marks Yavin 4 CO-OP Attack incompatible on native maps (IOI table)", () => {
    expect(nativeMapsCompatible("Yavin 4", "CO-OP Attack")).toBe(false);
  });

  it("keeps a match IOI runs compatible", () => {
    expect(nativeMapsCompatible("Yavin 4", "Galactic Assault")).toBe(true);
  });
});
