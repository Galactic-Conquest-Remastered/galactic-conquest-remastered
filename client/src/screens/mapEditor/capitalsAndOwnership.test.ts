// Tests for clearing capitals, era capital inheritance across matchups, and the ownership tools (paint, swap).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ERA_MATCHUPS } from "@shared/galaxy/matchupControl.js";
import { GalaxySchemaFactory, resolveGalaxyForMatchup } from "@shared/galaxy/schema.js";
import { ShippedCatalog } from "../../app/ShippedCatalog.js";
import {
  createBlankGalaxyDraft,
  findExistingCapitalForSide,
  getEffectivePlanetControl,
  planetFromPreset,
  serializeGalaxyObject,
  setPlanetCapital,
  setPlanetOwner,
  setPlanetsOwner,
  swapSideOwnership,
  toggleDraftLane,
  validateGalaxyDraft,
  type EditorGalaxyDraft,
} from "./galaxyDraft.js";
import { STAR_WARS_PLANET_PRESETS } from "./planetPresets.js";
import { historyReducer } from "./useDraftHistory.js";

const CW = "galactic-republic@separatist-alliance";
const CIS_VS_EMPIRE = "separatist-alliance@galactic-empire";

/** Blank galaxy (Yavin 4 = A, Coruscant = B, both capitals) plus Geonosis, Naboo and a waypoint, all linked. */
function fixture(): EditorGalaxyDraft {
  let draft = createBlankGalaxyDraft();
  for (const id of ["geonosis", "naboo"]) {
    const preset = STAR_WARS_PLANET_PRESETS.find((p) => p.id === id)!;
    const planet = planetFromPreset(preset, draft.planets.length * 3, 12, draft.planets);
    draft = { ...draft, planets: [...draft.planets, planet] };
    draft = toggleDraftLane(draft, "yavin4", planet.id);
  }
  return draft;
}

/** Capital planet id per side for the matchup. */
function capitals(draft: EditorGalaxyDraft, key: string): { a?: string; b?: string } {
  return {
    a: findExistingCapitalForSide(draft, "a", key)?.id,
    b: findExistingCapitalForSide(draft, "b", key)?.id,
  };
}

describe("clearing a capital", () => {
  it("clears on the base galaxy and says how to finish the half-set pair", () => {
    let draft = fixture();
    draft = setPlanetCapital(draft, "yavin4", undefined);
    expect(draft.planets.find((p) => p.id === "yavin4")?.capital).toBeUndefined();
    const half = validateGalaxyDraft(draft);
    expect(half.valid).toBe(false);
    expect(half.capitalsOk).toBe(false);
    expect(half.issues[0]).toBe("Faction A has no capital. Pick one for Faction A, or set Faction B's capital to None.");

    draft = setPlanetCapital(draft, "naboo", "a");
    expect(capitals(draft, "any")).toEqual({ a: "naboo", b: "coruscant" });
    expect(validateGalaxyDraft(draft).capitalsOk).toBe(true);
  });

  it("clears a capital a matchup inherits from the base galaxy, so a different planet can be chosen", () => {
    let draft = fixture();
    expect(capitals(draft, CW).a).toBe("yavin4");
    draft = setPlanetCapital(draft, "yavin4", undefined, CW);
    expect(capitals(draft, CW).a).toBeUndefined();
    expect(getEffectivePlanetControl(draft, draft.planets[0]!, CW).owner).toBe("a");
    draft = setPlanetCapital(draft, "naboo", "a", CW);
    expect(capitals(draft, CW)).toEqual({ a: "naboo", b: "coruscant" });
    // The base galaxy is untouched.
    expect(capitals(draft, "any")).toEqual({ a: "yavin4", b: "coruscant" });
    expect(validateGalaxyDraft(draft).valid).toBe(true);
  });

  it("keeps a capital cleared in one matchup from returning after an owner change", () => {
    let draft = fixture();
    draft = setPlanetOwner(draft, "yavin4", "b", CW);
    expect(capitals(draft, CW).a).toBeUndefined();
    draft = setPlanetOwner(draft, "yavin4", "a", CW);
    expect(capitals(draft, CW).a).toBeUndefined();
  });
});

describe("era capital inheritance", () => {
  /** Geonosis is the Separatist capital in the Clone Wars matchup. */
  function withCloneWarsCapital(): EditorGalaxyDraft {
    return setPlanetCapital(fixture(), "geonosis", "b", CW);
  }

  it("lets every other matchup with that faction inherit the era capital", () => {
    const draft = withCloneWarsCapital();
    expect(capitals(draft, CW)).toEqual({ a: "yavin4", b: "geonosis" });
    // Separatists on side A, then side B; the opponent keeps the base capital.
    expect(capitals(draft, CIS_VS_EMPIRE)).toEqual({ a: "geonosis", b: "coruscant" });
    expect(capitals(draft, "galactic-empire@separatist-alliance")).toEqual({ a: "yavin4", b: "geonosis" });
    expect(getEffectivePlanetControl(draft, draft.planets.find((p) => p.id === "geonosis")!, CIS_VS_EMPIRE).owner).toBe("a");
    expect(draft.matchups[CIS_VS_EMPIRE]).toBeUndefined();
  });

  it("agrees with the schema resolver the game uses", () => {
    const draft = withCloneWarsCapital();
    const parsed = GalaxySchemaFactory.parseFile(serializeGalaxyObject(draft));
    for (const [a, b] of [
      ["separatist-alliance", "galactic-empire"],
      ["galactic-empire", "separatist-alliance"],
      ["separatist-alliance", "first-order"],
      ["galactic-republic", "separatist-alliance"],
    ] as const) {
      const resolved = resolveGalaxyForMatchup(parsed, { a, b });
      const got = {
        a: resolved.planets.find((p) => p.capital === "a")?.id,
        b: resolved.planets.find((p) => p.capital === "b")?.id,
      };
      expect(got, `${a}@${b}`).toEqual(capitals(draft, `${a}@${b}`));
    }
  });

  it("prefers a capital the matchup sets itself", () => {
    let draft = withCloneWarsCapital();
    draft = setPlanetCapital(draft, "naboo", "a", CIS_VS_EMPIRE);
    expect(capitals(draft, CIS_VS_EMPIRE).a).toBe("naboo");
    expect(validateGalaxyDraft(draft).valid).toBe(true);
  });

  it("stays cleared when the matchup clears the inherited capital", () => {
    let draft = withCloneWarsCapital();
    draft = setPlanetCapital(draft, "geonosis", undefined, CIS_VS_EMPIRE);
    // Back to the base galaxy's capital for that slot.
    expect(capitals(draft, CIS_VS_EMPIRE)).toEqual({ a: "yavin4", b: "coruscant" });
  });

  it("does not apply inside an unrelated base galaxy view", () => {
    expect(capitals(withCloneWarsCapital(), "any")).toEqual({ a: "yavin4", b: "coruscant" });
  });

  it("uses the same era pairs as the catalog's same-era presets and the server", () => {
    const presets = ShippedCatalog.instance
      .listMatchupPresets()
      .filter((p) => p.sameEra)
      .map((p) => [p.factions.a.id, p.factions.b.id]);
    expect(presets).toEqual(ERA_MATCHUPS.map(([a, b]) => [a, b]));
    const rust = readFileSync(resolve(process.cwd(), "../server/gc-content/src/galaxy/matchup.rs"), "utf8");
    for (const [a, b] of ERA_MATCHUPS) expect(rust).toContain(`("${a}", "${b}")`);
  });
});

describe("ownership tools", () => {
  it("paints the listed worlds, skips waypoints, and drops a capital that loses its owner", () => {
    let draft = fixture();
    draft = { ...draft, planets: draft.planets.map((p) => (p.id === "naboo" ? { ...p, capturable: false, owner: null } : p)) };
    const painted = setPlanetsOwner(draft, ["yavin4", "geonosis", "naboo"], "b");
    const byId = Object.fromEntries(painted.planets.map((p) => [p.id, p]));
    expect(byId.yavin4).toMatchObject({ owner: "b", capital: undefined });
    expect(byId.geonosis?.owner).toBe("b");
    expect(byId.naboo?.owner).toBeNull();
    expect(byId.coruscant).toMatchObject({ owner: "b", capital: "b" });
    expect(setPlanetsOwner(draft, ["geonosis"], null).planets.find((p) => p.id === "geonosis")?.owner).toBeNull();
    expect(draft.planets.find((p) => p.id === "yavin4")?.owner).toBe("a");
  });

  it("paints inside a matchup without touching the base galaxy", () => {
    const draft = setPlanetsOwner(fixture(), ["geonosis", "naboo"], "a", CW);
    expect(getEffectivePlanetControl(draft, draft.planets.find((p) => p.id === "naboo")!, CW).owner).toBe("a");
    expect(draft.planets.find((p) => p.id === "naboo")?.owner).toBeNull();
  });

  it("is one undo step for a whole box", () => {
    const start = fixture();
    const ids = ["geonosis", "naboo"];
    const history = historyReducer(
      { past: [], present: start, future: [], lastEditAt: 0 },
      { kind: "edit", at: 1, update: (d) => setPlanetsOwner(d, ids, "a") },
    );
    expect(history.present.planets.filter((p) => p.owner === "a")).toHaveLength(3);
    expect(historyReducer(history, { kind: "undo" }).present).toBe(start);
  });

  it("swaps Faction A and B on the base galaxy, with capitals and fleet starts", () => {
    let draft = setPlanetsOwner(fixture(), ["geonosis"], "a");
    const swapped = swapSideOwnership(draft);
    const byId = Object.fromEntries(swapped.planets.map((p) => [p.id, p]));
    expect(byId.yavin4).toMatchObject({ owner: "b", capital: "b" });
    expect(byId.coruscant).toMatchObject({ owner: "a", capital: "a" });
    expect(byId.geonosis?.owner).toBe("b");
    expect(byId.naboo?.owner).toBeNull();
    expect(swapped.fleetStart).toEqual({ a: draft.fleetStart.b, b: draft.fleetStart.a });
    expect(validateGalaxyDraft(swapped).valid).toBe(true);
    draft = swapSideOwnership(swapped);
    expect(draft.planets.map((p) => [p.id, p.owner, p.capital])).toEqual(
      fixture().planets.map((p) => [p.id, p.id === "geonosis" ? "a" : p.owner, p.capital]),
    );
  });

  it("swaps inside a matchup, keeping the capitals valid and the base galaxy unchanged", () => {
    const base = setPlanetsOwner(fixture(), ["geonosis"], "a");
    const swapped = swapSideOwnership(base, CW);
    expect(capitals(swapped, CW)).toEqual({ a: "coruscant", b: "yavin4" });
    const control = (d: EditorGalaxyDraft, id: string) => getEffectivePlanetControl(d, d.planets.find((p) => p.id === id)!, CW);
    expect(control(swapped, "geonosis").owner).toBe("b");
    expect(control(swapped, "naboo").owner).toBeNull();
    expect(swapped.planets).toEqual(base.planets);
    expect(validateGalaxyDraft(swapped).valid).toBe(true);
    const back = swapSideOwnership(swapped, CW);
    expect(capitals(back, CW)).toEqual({ a: "yavin4", b: "coruscant" });
    expect(control(back, "geonosis").owner).toBe("a");
  });
});
