// Per-match era fallbacks: map file round trip, editor draft operations, and which maps an era can play.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import classic from "@content/galaxies/classic-galaxy.galaxy.json" with { type: "json" };
import { GalaxyDefinitionSchema } from "@shared/galaxy/schema.js";
import nativeWorlds from "@shared/mods/native-worlds.json" with { type: "json" };
import { eraAllows, eraOfMatchup } from "./eraLockCompat";
import {
  draftFromDefinition,
  matchKey,
  moveEraFallbacks,
  serializeGalaxyObject,
  setEraFallback,
} from "./galaxyDraft";

const HOTH_ASSAULT = { map: "Hoth", gamemode: "Galactic Assault" };
const HOTH_BLAST = { map: "Hoth", gamemode: "Blast" };
const KAMINO = { map: "Kamino", gamemode: "Blast" };

const base = () => draftFromDefinition(GalaxyDefinitionSchema.parse(classic));
const hoth = (draft: ReturnType<typeof base>) => draft.planets.find((p) => p.id === "hoth")!;
const fallbacks = (draft: ReturnType<typeof base>, match: typeof HOTH_ASSAULT) =>
  hoth(draft).eraFallbacks?.[matchKey(match.map, match.gamemode)];

describe("era fallbacks", () => {
  it("keeps the client's world table equal to the server's", () => {
    const server = readFileSync(resolve(__dirname, "../../../../server/gc-content/data/native-worlds.json"), "utf8");
    expect(nativeWorlds).toEqual(JSON.parse(server));
  });

  it("sets and clears one era of one match", () => {
    const set = setEraFallback(base(), "hoth", HOTH_ASSAULT, "prequel", KAMINO);
    expect(fallbacks(set, HOTH_ASSAULT)?.prequel).toEqual(KAMINO);
    const cleared = setEraFallback(set, "hoth", HOTH_ASSAULT, "prequel", null);
    expect(fallbacks(cleared, HOTH_ASSAULT)?.prequel).toBeUndefined();
  });

  it("survives a map file round trip on the match it backs", () => {
    const draft = setEraFallback(base(), "hoth", HOTH_ASSAULT, "prequel", KAMINO);
    const again = draftFromDefinition(GalaxyDefinitionSchema.parse(serializeGalaxyObject(draft)));
    expect(hoth(again).eraFallbacks).toEqual(hoth(draft).eraFallbacks);
    expect(hoth(again).battle).toEqual(hoth(draft).battle);
  });

  it("follows a match that is swapped for another", () => {
    const draft = setEraFallback(base(), "hoth", HOTH_ASSAULT, "prequel", KAMINO);
    const moved = moveEraFallbacks(hoth(draft).eraFallbacks, HOTH_ASSAULT, HOTH_BLAST);
    expect(moved?.[matchKey("Hoth", "Blast")]?.prequel).toEqual(KAMINO);
    expect(moved?.[matchKey("Hoth", "Galactic Assault")]).toBeUndefined();
  });

  it("plays an era's own worlds and hero modes as they are", () => {
    expect(eraAllows("prequel", "Naboo", "Galactic Assault")).toBe(true);
    expect(eraAllows("prequel", "Hoth", "Galactic Assault")).toBe(false);
    expect(eraAllows("prequel", "Hoth", "Heroes Versus Villains")).toBe(true);
  });

  it("reads the era off a same-era matchup only", () => {
    expect(eraOfMatchup("separatist-alliance@galactic-republic")).toBe("prequel");
    expect(eraOfMatchup("galactic-republic@galactic-empire")).toBeUndefined();
    expect(eraOfMatchup("any")).toBeUndefined();
  });
});
