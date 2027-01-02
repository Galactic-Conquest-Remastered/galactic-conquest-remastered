// Unit tests for Star Wars planet presets, biome-to-battle rankings, and Map Editor draft state.
import { describe, expect, it } from "vitest";
import { MapCatalog } from "@shared/galaxy/mapCatalog.js";
import { GalaxySchemaFactory, resolveGalaxyForMatchup } from "@shared/galaxy/schema.js";
import classicJson from "@content/test/galaxies/classic.galaxy.json" with { type: "json" };
import { OCEAN } from "../../galaxy/planets/recipes/ocean.js";
import { recipeForLook } from "../../galaxy/planets/recipes/index.js";
import {
  BATTLE_MODE_CATEGORIES,
  listRankedBattlePairs,
  listRankedMapsForLook,
} from "./biomeMap.js";
import {
  BF2_PLANET_PRESETS,
  PLANET_TYPE_PRESETS,
  STAR_WARS_PLANET_PRESETS,
} from "./planetPresets.js";
import {
  addBattleOption,
  autoLinkDisconnected,
  battleOptionsList,
  clearPlanetMatchupOverride,
  createBlankGalaxyDraft,
  draftFromDefinition,
  draftToGalaxyViewState,
  findBonusConflict,
  findExistingCapitalForSide,
  nonOverlappingCoords,
  optionsToBattleSpec,
  planetFromPreset,
  presetBattleSpec,
  removeBattleOption,
  removeDraftPlanet,
  resolveBonusAutoScope,
  resolveMatchupKeyDescriptor,
  serializeGalaxyObject,
  setPlanetCapital,
  setPlanetOwner,
  setPlanetWaypoint,
  toggleDraftLane,
  validateBattleProbabilities,
  validateGalaxyDraft,
} from "./galaxyDraft.js";

describe("planetPresets and biomeMap", () => {
  it("resolves every capturable preset defaultBattle through MapCatalog without duplicate ids", () => {
    const ids = new Set<string>();
    for (const preset of STAR_WARS_PLANET_PRESETS) {
      expect(ids.has(preset.id)).toBe(false);
      ids.add(preset.id);
      if (preset.capturable) {
        expect(preset.defaultBattle).toBeDefined();
        const resolved = MapCatalog.instance.resolve(
          preset.defaultBattle!.map,
          preset.defaultBattle!.gamemode,
        );
        expect(resolved, `Preset ${preset.id} battle failed to resolve`).toBeDefined();
      }
    }
  });

  it("ranks water world battles with Kamino first and filters via search query", () => {
    const oceanAll = listRankedBattlePairs("ocean");
    expect(oceanAll[0]?.map).toBe("Kamino");
    expect(oceanAll[0]?.recommended).toBe(true);

    const hothRank = oceanAll.findIndex((entry) => entry.map === "Hoth");
    const kaminoRank = oceanAll.findIndex((entry) => entry.map === "Kamino");
    const scarifRank = oceanAll.findIndex((entry) => entry.map === "Scarif");
    expect(kaminoRank).toBeGreaterThanOrEqual(0);
    expect(scarifRank).toBeGreaterThan(kaminoRank);
    expect(hothRank).toBeGreaterThan(scarifRank);

    const filtered = listRankedBattlePairs("ocean", "scarif");
    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered.every((entry) => entry.map.toLowerCase().includes("scarif"))).toBe(true);
  });

  it("ranks ice, gas, and filtered maps appropriately first", () => {
    expect(listRankedBattlePairs("ice")[0]?.map).toBe("Hoth");
    expect(listRankedBattlePairs("gas")[0]?.map).toBe("Bespin");
    expect(listRankedBattlePairs("rock", "death star")[0]?.map).toBe("Death Star II");
  });
});

describe("galaxyDraft", () => {
  it("creates a valid blank galaxy with planetScale and cameraZoom reflected in 3D preview", () => {
    let draft = createBlankGalaxyDraft();
    draft = { ...draft, planetScale: 1.8, cameraZoom: 95 };
    const validation = validateGalaxyDraft(draft);
    expect(validation.valid).toBe(true);

    const parsed = GalaxySchemaFactory.parseFile(serializeGalaxyObject(draft));
    expect(parsed.planetScale).toBe(1.8);
    expect(parsed.cameraZoom).toBe(95);

    const view = draftToGalaxyViewState(draft);
    expect(view.defaultZoom).toBe(95);
    expect(view.planets[0]?.radius).toBeCloseTo(draft.planets[0]!.radius * 1.8, 5);
  });

  it("clones the test classic galaxy into an editable unique custom draft", () => {
    const full = GalaxySchemaFactory.parseFile(classicJson, "classic");
    const draft = draftFromDefinition(full, {
      cloneAsUser: true,
      shippedIds: new Set(["classic", "duel"]),
      existingIds: new Set(),
    });
    expect(draft.id).toBe("classic-custom");
    expect(draft.planets.length).toBe(full.planets.length);
    expect(validateGalaxyDraft(draft).valid).toBe(true);
  });

  it("places preset planets, detects isolation, auto-links islands, and enforces single capital per side", () => {
    let draft = createBlankGalaxyDraft();
    const kaminoPreset = STAR_WARS_PLANET_PRESETS.find((p) => p.id === "kamino")!;
    const coords = nonOverlappingCoords(0, 12, draft.planets);
    const kamino = planetFromPreset(kaminoPreset, coords.x, coords.z, draft.planets);
    draft = { ...draft, planets: [...draft.planets, kamino] };

    expect(validateGalaxyDraft(draft).connected).toBe(false);
    draft = autoLinkDisconnected(draft);
    expect(validateGalaxyDraft(draft).connected).toBe(true);

    draft = setPlanetCapital(draft, kamino.id, "a");
    expect(draft.planets.find((p) => p.id === "yavin4")?.capital).toBeUndefined();
    expect(draft.planets.find((p) => p.id === kamino.id)?.owner).toBe("a");
    expect(draft.planets.find((p) => p.id === kamino.id)?.capital).toBe("a");

    draft = setPlanetOwner(draft, kamino.id, null);
    expect(draft.planets.find((p) => p.id === kamino.id)?.capital).toBeUndefined();

    draft = toggleDraftLane(draft, "yavin4", "coruscant");
    draft = removeDraftPlanet(draft, kamino.id);
    expect(draft.planets.some((p) => p.id === kamino.id)).toBe(false);
  });

  it("round-trips per-planet surface noise and shader tuning parameters and filters supported modes per planet", () => {
    let draft = createBlankGalaxyDraft();
    draft = {
      ...draft,
      planets: draft.planets.map((p, i) =>
        i === 0
          ? { ...p, seed: 0.73, relief: 0.28, erosionColor: 0.65, clouds: 0.15, lights: 1.4, tilt: -0.45 }
          : p,
      ),
    };
    const parsed = GalaxySchemaFactory.parseFile(serializeGalaxyObject(draft));
    expect(parsed.planets[0]?.layout.seed).toBe(0.73);
    expect(parsed.planets[0]?.layout.relief).toBe(0.28);
    expect(parsed.planets[0]?.layout.erosionColor).toBe(0.65);
    expect(parsed.planets[0]?.layout.clouds).toBe(0.15);
    expect(parsed.planets[0]?.layout.lights).toBe(1.4);
    expect(parsed.planets[0]?.layout.tilt).toBe(-0.45);

    const rehydrated = draftFromDefinition(parsed);
    const view = draftToGalaxyViewState(rehydrated);
    expect(view.planets[0]?.tuning).toEqual({
      seed: 0.73,
      relief: 0.28,
      erosionColor: 0.65,
      clouds: 0.15,
      lights: 1.4,
      tilt: -0.45,
    });

    const oceanMaps = listRankedMapsForLook("ocean");
    expect(oceanMaps[0]?.map).toBe("Kamino");
    const fondor = oceanMaps.find((m) => m.map === "Fondor")!;
    expect(fondor.supportedModes.has("Starfighter Assault")).toBe(true);
    expect(fondor.supportedModes.has("Heroes Versus Villains")).toBe(false);
    expect(BATTLE_MODE_CATEGORIES.some((c) => c.id === "heroes")).toBe(true);
    expect(BATTLE_MODE_CATEGORIES.flatMap((c) => c.modes).some((m) => m.startsWith("CO-OP"))).toBe(false);
  });

  it("defaults cloud cover to opaque weather on desert, forest, jungle, ice and lava", () => {
    for (const look of ["desert", "forest", "jungle", "ice", "lava"] as const) {
      expect(recipeForLook(look).clouds.opacity).toBe(1);
    }
  });

  it("uses tuned default ocean recipe parameters, keeps CO-OP and Ewok Hunt out, and validates 0..1 probabilities summing to 1", () => {
    expect(OCEAN.defaultSeed).toBe(0.2);
    expect(OCEAN.reliefScale).toBe(0.05);
    expect(OCEAN.clouds.opacity).toBe(1);
    expect(OCEAN.lights.power).toBe(0.9);
    expect(OCEAN.axisTilt).toBe(0.6);

    const allPairs = listRankedBattlePairs("forest");
    expect(allPairs.some((p) => p.gamemode === "CO-OP Attack")).toBe(false);
    expect(allPairs.some((p) => p.gamemode === "CO-OP Defend")).toBe(false);
    expect(allPairs.some((p) => p.gamemode === "Ewok Hunt")).toBe(false);
    expect(allPairs.some((p) => p.gamemode === "Supremacy Ground")).toBe(false);
    expect(allPairs.some((p) => p.gamemode === "Supremacy Space")).toBe(false);
    expect(BATTLE_MODE_CATEGORIES.flatMap((c) => c.modes)).not.toContain("Supremacy Ground");
    expect(BATTLE_MODE_CATEGORIES.flatMap((c) => c.modes)).not.toContain("Supremacy Space");

    expect(PLANET_TYPE_PRESETS.length).toBeGreaterThanOrEqual(9);
    const kaminoBf2 = BF2_PLANET_PRESETS.find((p) => p.id === "kamino")!;
    const kaminoPlanet = planetFromPreset(kaminoBf2, 0, 0, []);
    expect(kaminoPlanet.look).toBe("ocean");
    const opts = battleOptionsList(kaminoPlanet.battle);
    expect(opts.length).toBeGreaterThan(1);
    expect(validateBattleProbabilities(opts).valid).toBe(true);
    expect(opts.reduce((sum, o) => sum + o.weight, 0)).toBeCloseTo(1, 4);
    expect(opts.some((o) => o.gamemode.includes("CO-OP"))).toBe(false);
    expect(opts.some((o) => /Hero|Starfighter/.test(o.gamemode) || o.gamemode === "Ewok Hunt")).toBe(false);

    const invalid = opts.map((o, idx) => (idx === 0 ? { ...o, weight: 0.9 } : o));
    expect(validateBattleProbabilities(invalid).valid).toBe(false);
    let draft = createBlankGalaxyDraft();
    draft = {
      ...draft,
      planets: draft.planets.map((p, idx) =>
        idx === 0 ? { ...p, battle: optionsToBattleSpec(invalid) } : p,
      ),
    };
    const badCheck = validateGalaxyDraft(draft);
    expect(badCheck.valid).toBe(false);
    expect(badCheck.issues.some((m) => m.includes("sum to 1"))).toBe(true);

    const trimmed = removeBattleOption(opts, 0);
    expect(validateBattleProbabilities(trimmed).valid).toBe(true);
    const extended = addBattleOption([{ map: "Naboo", gamemode: "Galactic Assault", weight: 1 }], {
      map: "Naboo",
      gamemode: "Supremacy",
    });
    expect(validateBattleProbabilities(extended).valid).toBe(true);
  });

  it("gives a BF2 planet its own map and a generic world a random BF2 map of its type", () => {
    const naboo = BF2_PLANET_PRESETS.find((p) => p.id === "naboo")!;
    const naboOpts = battleOptionsList(presetBattleSpec(naboo));
    expect(naboOpts.length).toBeGreaterThan(0);
    expect(naboOpts.every((o) => o.map.startsWith("Naboo"))).toBe(true);

    const forest = PLANET_TYPE_PRESETS.find((p) => p.capturable && p.look === "forest")!;
    const forestMaps = ["Naboo", "Endor", "Takodana"];
    for (let i = 0; i < 20; i += 1) {
      const opts = battleOptionsList(presetBattleSpec(forest));
      expect(opts.length).toBeGreaterThan(0);
      expect(opts.every((o) => forestMaps.some((m) => o.map.startsWith(m)))).toBe(true);
    }
  });

  it("turns a world into a waypoint and back, but never a fleet start", () => {
    const blank = createBlankGalaxyDraft();
    const desert = PLANET_TYPE_PRESETS.find((p) => p.look === "desert")!;
    const extra = { ...planetFromPreset(desert, 9, 9, blank.planets), owner: "a" as const };
    let draft = { ...blank, planets: [...blank.planets, extra] };

    expect(setPlanetWaypoint(draft, draft.fleetStart.a, true)).toBe(draft);

    draft = setPlanetWaypoint(draft, extra.id, true);
    const waypoint = draft.planets.find((p) => p.id === extra.id)!;
    expect(waypoint.capturable).toBe(false);
    expect(waypoint.owner).toBeNull();
    expect(waypoint.look).toBeUndefined();

    draft = setPlanetWaypoint(draft, extra.id, false);
    const world = draft.planets.find((p) => p.id === extra.id)!;
    expect(world.capturable).toBe(true);
    expect(world.battle).toBeDefined();
    expect(world.look).toBe(PLANET_TYPE_PRESETS[0]!.look);

    expect(PLANET_TYPE_PRESETS.some((p) => p.id === "waypoint" && !p.capturable)).toBe(true);
  });

  it("saves a waypoint with no look and no blurb when its description is empty", () => {
    const blank = createBlankGalaxyDraft();
    const preset = PLANET_TYPE_PRESETS.find((p) => p.id === "waypoint")!;
    const waypoint = { ...planetFromPreset(preset, 9, 9, blank.planets), blurb: "" };
    const draft = { ...blank, planets: [...blank.planets, waypoint], lanes: [...blank.lanes, [blank.planets[0]!.id, waypoint.id] as [string, string]] };

    const saved = serializeGalaxyObject(draft) as { planets: { id: string; layout: Record<string, unknown> }[] };
    const layout = saved.planets.find((p) => p.id === waypoint.id)!.layout;
    expect(layout).not.toHaveProperty("look");
    expect(layout).not.toHaveProperty("blurb");
    const parsed = GalaxySchemaFactory.safeParseFile(saved);
    expect(parsed.error?.issues).toBeUndefined();
    expect(parsed.data?.planets.find((p) => p.id === waypoint.id)?.layout).toMatchObject({ blurb: "" });
  });

  it("requires every capturable world to keep a multiplayer-playable mode alongside CO-OP", () => {
    const coop = { map: "Tatooine", gamemode: "CO-OP Attack", weight: 1 };
    // A playable galaxy fallback also covers a CO-OP-only world, so clear it unless a case sets one.
    const withBattle = (
      opts: { map: string; gamemode: string; weight: number }[],
      fallbackBattle?: { map: string; gamemode: string },
    ) => {
      const draft = createBlankGalaxyDraft();
      return validateGalaxyDraft({
        ...draft,
        fallbackBattle,
        planets: draft.planets.map((p, idx) =>
          idx === 0 ? { ...p, battle: optionsToBattleSpec(opts) } : p,
        ),
      });
    };

    const coopOnly = withBattle([coop]);
    expect(coopOnly.valid).toBe(false);
    expect(coopOnly.issues.some((m) => m.includes("single player"))).toBe(true);

    const covered = withBattle([coop], { map: "Tatooine", gamemode: "Blast" });
    expect(covered.issues.some((m) => m.includes("single player"))).toBe(false);

    const mixed = withBattle([
      { ...coop, weight: 0.5 },
      { map: "Tatooine", gamemode: "Galactic Assault", weight: 0.5 },
    ]);
    expect(mixed.issues.some((m) => m.includes("single player"))).toBe(false);
  });

  it("rejects duplicate bonuses per world and snaps matchup descriptors to canonical presets", () => {
    expect(
      findBonusConflict([{ type: "battle-income", percent: 25 }], { type: "battle-income", percent: 10 }),
    ).not.toBeNull();
    expect(findBonusConflict([{ type: "shipyard", percent: 20 }], { type: "trade-hub", units: 0.5 })).toBeNull();
    expect(
      findBonusConflict([{ type: "recruitment-center", itemId: "atst", amount: 1 }], {
        type: "recruitment-center",
        itemId: "atst",
        amount: 2,
      }),
    ).not.toBeNull();
    expect(
      findBonusConflict([{ type: "grant", itemId: "luke", qty: 1 }], {
        type: "grant",
        itemId: "luke",
        qty: 2,
      }),
    ).not.toBeNull();
    expect(
      findBonusConflict([{ type: "grant", itemId: "luke", qty: 1 }], {
        type: "unlock",
        itemId: "luke",
      }),
    ).toBeNull();

    let draft = createBlankGalaxyDraft();
    draft = {
      ...draft,
      planets: draft.planets.map((p, idx) =>
        idx === 0
          ? {
              ...p,
              bonuses: [
                { type: "grant", itemId: "luke", qty: 1 },
                { type: "grant", itemId: "luke", qty: 2 },
              ],
            }
          : p,
      ),
    };
    expect(validateGalaxyDraft(draft).valid).toBe(false);

    const revPreset = resolveMatchupKeyDescriptor("galactic-empire@rebel-alliance");
    expect(revPreset.mode).toBe("preset");
    expect(revPreset.key).toBe("rebel-alliance@galactic-empire");
    expect(revPreset.factions?.a.id).toBe("rebel-alliance");
    expect(revPreset.factions?.b.id).toBe("galactic-empire");

    const revEmpireCis = resolveMatchupKeyDescriptor("galactic-empire@separatist-alliance");
    expect(revEmpireCis.mode).toBe("preset");
    expect(revEmpireCis.key).toBe("separatist-alliance@galactic-empire");

    const unsupported = resolveMatchupKeyDescriptor("rebel-alliance@first-order");
    expect(unsupported.mode).toBe("any");
    expect(unsupported.key).toBe("any");

    const canonicalPreset = resolveMatchupKeyDescriptor("galactic-republic@separatist-alliance");
    expect(canonicalPreset.mode).toBe("preset");
    expect(canonicalPreset.presetName).toBeTruthy();
  });

  it("auto-resolves and locks faction scope on obvious item bonuses, while stripping unplayed bonuses on matchup resolution", () => {
    const deathScope = resolveBonusAutoScope("grant", "galactic-empire:empire-death-trooper");
    expect(deathScope.locked).toBe(true);
    expect(deathScope.factions).toEqual(["galactic-empire"]);

    const starScope = resolveBonusAutoScope("shop-discount", "all:star-level");
    expect(starScope.locked).toBe(false);
    expect(starScope.factions).toBeUndefined();

    const incomeScope = resolveBonusAutoScope("battle-income", "galactic-empire:empire-death-trooper");
    expect(incomeScope.locked).toBe(false);
    expect(incomeScope.factions).toBeUndefined();
    expect(resolveBonusAutoScope("recruitment-center", "galactic-empire:empire-death-trooper").locked).toBe(true);

    // A hero shared across eras scopes to every faction whose catalog has him, whichever row was picked.
    const chewieScope = resolveBonusAutoScope("grant", "rebel-alliance:chewbacca");
    expect(chewieScope.locked).toBe(true);
    expect([...chewieScope.factions!].sort()).toEqual(["galactic-republic", "rebel-alliance", "resistance"]);
    expect(resolveBonusAutoScope("unlock", "yoda").factions?.slice().sort()).toEqual([
      "galactic-republic",
      "rebel-alliance",
    ]);
    expect(resolveBonusAutoScope("shop-discount", "first-order:emperor").factions?.slice().sort()).toEqual([
      "first-order",
      "galactic-empire",
    ]);
    // A faction unit id scopes to its own faction.
    expect(resolveBonusAutoScope("grant", "rebel-alliance:rebel-ewok-hunter").factions).toEqual(["rebel-alliance"]);

    // Faction-scoped bonuses on different units (Clone Commando vs Ewok Hunter) do not conflict.
    expect(
      findBonusConflict(
        [{ type: "unlock", itemId: "republic-clone-commando", factions: ["galactic-republic"] }],
        { type: "unlock", itemId: "rebel-ewok-hunter", factions: ["rebel-alliance"] },
      ),
    ).toBeNull();

    // Serialization + resolveGalaxyForMatchup strips bonuses when neither playing faction is in scope.
    let draft = createBlankGalaxyDraft();
    draft = {
      ...draft,
      planets: draft.planets.map((p, idx) =>
        idx === 0
          ? {
              ...p,
              bonuses: [
                { type: "grant", itemId: "empire-death-trooper", qty: 1, factions: ["galactic-empire"] },
                { type: "battle-income", percent: 25 },
              ],
            }
          : p,
      ),
    };
    const parsed = GalaxySchemaFactory.parseFile(serializeGalaxyObject(draft));
    const cwResolved = resolveGalaxyForMatchup(parsed, {
      a: "galactic-republic",
      b: "separatist-alliance",
    });
    expect(cwResolved.planets[0]?.bonuses).toEqual([{ type: "battle-income", percent: 25 }]);

    const gcwResolved = resolveGalaxyForMatchup(parsed, {
      a: "rebel-alliance",
      b: "galactic-empire",
    });
    expect(gcwResolved.planets[0]?.bonuses).toHaveLength(2);
  });

  it("supports matchup-specific ownership/capital overrides, detects duplicate capitals, and hides fleets in editor preview", () => {
    let draft = createBlankGalaxyDraft();
    const nabooPreset = STAR_WARS_PLANET_PRESETS.find((p) => p.id === "naboo")!;
    const naboo = planetFromPreset(nabooPreset, 0, 10, draft.planets);
    draft = { ...draft, planets: [...draft.planets, naboo] };
    draft = toggleDraftLane(draft, "yavin4", naboo.id);

    // Duplicate capital lookup catches existing Faction A capital ("yavin4").
    expect(findExistingCapitalForSide(draft, "a", "any", naboo.id)?.id).toBe("yavin4");

    // Configure Clone Wars matchup override where Naboo is Republic capital and Yavin 4 is neutral.
    const cw = "galactic-republic@separatist-alliance";
    draft = setPlanetOwner(draft, "yavin4", null, cw);
    draft = setPlanetCapital(draft, naboo.id, "a", cw);

    const viewAny = draftToGalaxyViewState(draft, "any");
    expect(viewAny.fleets).toEqual([]);
    expect(viewAny.planets.find((p) => p.id === "yavin4")?.isCapital).toBe(true);

    const viewCw = draftToGalaxyViewState(draft, cw);
    expect(viewCw.factions.a.id).toBe("galactic-republic");
    expect(viewCw.factions.b.id).toBe("separatist-alliance");
    expect(viewCw.planets.find((p) => p.id === "yavin4")?.owner).toBeNull();
    expect(viewCw.planets.find((p) => p.id === naboo.id)?.isCapital).toBe(true);

    const parsed = GalaxySchemaFactory.parseFile(serializeGalaxyObject(draft));
    const resolvedCw = resolveGalaxyForMatchup(parsed, {
      a: "galactic-republic",
      b: "separatist-alliance",
    });
    expect(resolvedCw.planets.find((p) => p.id === naboo.id)?.capital).toBe("a");
    expect(resolvedCw.planets.find((p) => p.id === "yavin4")?.owner).toBeNull();

    draft = clearPlanetMatchupOverride(draft, naboo.id, cw);
    expect(draft.matchups[cw]?.planets[naboo.id]).toBeUndefined();
  });

  it("keeps a pack grant and an old count grant through export, and previews each in its own unit", () => {
    let draft = createBlankGalaxyDraft();
    const id = draft.planets[0]!.id;
    const bonuses = [
      { type: "grant" as const, itemId: "empire-rocket-trooper", packs: 2 },
      { type: "grant" as const, itemId: "rebel-rocket-trooper", qty: 20 },
    ];
    draft = { ...draft, planets: draft.planets.map((p) => (p.id === id ? { ...p, bonuses } : p)) };
    const exported = serializeGalaxyObject(draft) as { planets: { id: string; bonuses?: unknown[] }[] };
    expect(exported.planets.find((p) => p.id === id)?.bonuses).toEqual(bonuses);
    const shown = draftToGalaxyViewState(draft, "galactic-empire|rebel-alliance").planets.find((p) => p.id === id)?.bonuses;
    expect(shown?.map((b) => (b.type === "grant" ? [b.qty, b.inPacks] : null))).toEqual([
      [2, true],
      [20, false],
    ]);
  });

  it("keeps percent and flat recruitment centers through export, and previews each in its own unit", () => {
    let draft = createBlankGalaxyDraft();
    const id = draft.planets[0]!.id;
    const bonuses = [
      { type: "recruitment-center" as const, itemId: "empire-rocket-trooper", percent: 25 },
      { type: "recruitment-center" as const, itemId: "rebel-rocket-trooper", amount: 2 },
    ];
    draft = { ...draft, planets: draft.planets.map((p) => (p.id === id ? { ...p, bonuses } : p)) };
    const exported = serializeGalaxyObject(draft) as { planets: { id: string; bonuses?: unknown[] }[] };
    expect(exported.planets.find((p) => p.id === id)?.bonuses).toEqual(bonuses);
    const shown = draftToGalaxyViewState(draft, "galactic-empire|rebel-alliance").planets.find((p) => p.id === id)?.bonuses;
    expect(shown?.map((b) => (b.type === "recruitment-center" ? [b.amount, b.inPercent] : null))).toEqual([
      [25, true],
      [2, false],
    ]);
  });
});
