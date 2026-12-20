// Verifies matchup-specific contrast overrides for faction palettes.
import { describe, expect, it } from "vitest";
import { FACTION_COLORS, factionPalette, isRepublicVsFirstOrder } from "./presentation.js";
import { SidePresentation } from "./SidePresentation.js";

describe("factionPalette", () => {
  it("gives Republic and First Order contrasting colors when facing each other in either order", () => {
    expect(isRepublicVsFirstOrder("galactic-republic", "first-order")).toBe(true);
    expect(isRepublicVsFirstOrder("first-order", "galactic-republic")).toBe(true);

    const repAsA = factionPalette("a", "galactic-republic", "first-order");
    const foAsB = factionPalette("b", "first-order", "galactic-republic");
    expect(repAsA.hex).not.toBe(FACTION_COLORS["galactic-republic"]!.hex);
    expect(foAsB.hex).not.toBe(FACTION_COLORS["first-order"]!.hex);
    expect(repAsA.hex).not.toBe(foAsB.hex);

    const foAsA = factionPalette("a", "first-order", "galactic-republic");
    const repAsB = factionPalette("b", "galactic-republic", "first-order");
    expect(foAsA).toEqual(foAsB);
    expect(repAsB).toEqual(repAsA);
  });

  it("keeps default faction colors outside Republic vs First Order", () => {
    expect(isRepublicVsFirstOrder("galactic-republic", "separatist-alliance")).toBe(false);
    expect(isRepublicVsFirstOrder("resistance", "first-order")).toBe(false);
    expect(factionPalette("a", "galactic-republic", "separatist-alliance")).toEqual(
      FACTION_COLORS["galactic-republic"],
    );
    expect(factionPalette("b", "first-order", "resistance")).toEqual(
      FACTION_COLORS["first-order"],
    );
    expect(factionPalette("a", "galactic-republic")).toEqual(FACTION_COLORS["galactic-republic"]);
  });

  it("flows through SidePresentation.display using both faction ids", () => {
    const repVsFo = {
      factions: {
        a: { id: "galactic-republic", name: "Galactic Republic" },
        b: { id: "first-order", name: "First Order" },
      },
    };
    expect(SidePresentation.instance.display(repVsFo, "a").hex).toBe(
      factionPalette("a", "galactic-republic", "first-order").hex,
    );
    expect(SidePresentation.instance.display(repVsFo, "b").hex).toBe(
      factionPalette("b", "first-order", "galactic-republic").hex,
    );
  });
});
