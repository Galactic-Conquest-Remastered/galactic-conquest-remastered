// Pure immutable draft state, presets, matchup overrides, graph operations, validation, and 3D preview conversion for Map Editor.
import type { PlanetBonus } from "@shared/galaxy/bonuses.js";
import { MapCatalog } from "@shared/galaxy/mapCatalog.js";
import { resolveMatchupControl, type ControlRow } from "@shared/galaxy/matchupControl.js";
import {
  GALAXY_CAMERA_ZOOM_DEFAULT,
  GALAXY_PLANET_SCALE_DEFAULT,
  GALAXY_SCHEMA_VERSION,
  GalaxySchemaFactory,
  PLANET_LAYOUT_MIN_SEPARATION,
  type GalaxyMatchupOverride,
  type GalaxySide,
  type NormalizedBattleLink,
  type NormalizedGalaxyDefinition,
  type PlanetLook,
  type Era,
  type EraFallback,
} from "@shared/galaxy/schema.js";
import { ShippedCatalog } from "../../app/ShippedCatalog.js";
import { MAP_SPREAD } from "../../galaxy/model/presentation.js";
import type { GalaxyPlanetView, GalaxyViewState, PlanetBonusView } from "../../galaxy/model/types.js";
import {
  BF2_PLANET_PRESETS,
  PLANET_TYPE_PRESETS,
  uniformBattleOptionsForBf2Map,
  uniformProbabilities,
  type PlanetPreset,
} from "./planetPresets.js";
import shopRules from "@content/factions/shop-rules.json" with { type: "json" };

export type EditorBattleSpec =
  | { kind: "fixed"; map: string; gamemode: string }
  | { kind: "weighted"; options: { map: string; gamemode: string; weight: number }[] };

export type EditorPlanet = {
  id: string;
  name: string;
  capturable: boolean;
  owner: GalaxySide | null;
  capital?: GalaxySide;
  x: number;
  z: number;
  radius: number;
  /** World type; absent on a waypoint, which has none. */
  look?: PlanetLook;
  blurb: string;
  hero?: string;
  seed?: number;
  relief?: number;
  erosionColor?: number;
  clouds?: number;
  lights?: number;
  tilt?: number;
  winMultiplier: number;
  lossMultiplier: number;
  bonuses: PlanetBonus[];
  battle?: EditorBattleSpec;
  fallbackBattle?: { map: string; gamemode: string };
  /** Per match (`matchKey`), what each era plays instead when cross-era battles are off. */
  eraFallbacks?: Record<string, Partial<Record<Era, { map: string; gamemode: string }>>>;
};

export type EditorMatchupPlanetOverride = {
  owner?: GalaxySide | null;
  /** A side makes the planet that side's capital here; `null` makes it no capital here. */
  capital?: GalaxySide | null;
};

export type EditorMatchupOverride = {
  planets: Record<string, EditorMatchupPlanetOverride>;
  fleetStart?: { a?: string; b?: string };
};

export type EditorGalaxyDraft = {
  id: string;
  name: string;
  description: string;
  planetScale: number;
  cameraZoom: number;
  planets: EditorPlanet[];
  lanes: [string, string][];
  fleetStart: { a: string; b: string };
  matchups: Record<string, EditorMatchupOverride>;
  spaceBattle: EditorBattleSpec;
  fallbackBattle?: { map: string; gamemode: string };
};

export type EditorMatchupOption = {
  key: string;
  label: string;
  group: "default" | "preset";
  factions: { a: { id: string; name: string }; b: { id: string; name: string } } | null;
};

export type BonusItemOption = {
  key: string;
  id: string;
  label: string;
  /** Bare item name, without the faction suffix `label` adds to shared ids. */
  name: string;
  group: string;
  factionId: string | null;
};

export type DraftValidation = {
  valid: boolean;
  issues: string[];
  hasSideA: boolean;
  hasSideB: boolean;
  connected: boolean;
  isolatedCount: number;
  capitalsOk: boolean;
  allBattlesSet: boolean;
  minSeparationOk: boolean;
};

export type ResolvedMatchupDescriptor = {
  key: string;
  mode: "any" | "preset";
  presetName: string | null;
  factions: { a: { id: string; name: string }; b: { id: string; name: string } } | null;
};

// Resolves any editor matchup key ("any" or "<factionA>@<factionB>") to "any" or its canonical preset.
export function resolveMatchupKeyDescriptor(matchupKey: string): ResolvedMatchupDescriptor {
  if (!matchupKey || matchupKey === "any" || !matchupKey.includes("@")) {
    return { key: "any", mode: "any", presetName: null, factions: null };
  }
  const [aId, bId] = matchupKey.split("@");
  if (!aId || !bId || aId === bId) {
    return { key: "any", mode: "any", presetName: null, factions: null };
  }
  const preset = ShippedCatalog.instance.findPresetForPair(aId, bId);
  if (!preset) {
    return { key: "any", mode: "any", presetName: null, factions: null };
  }
  return {
    key: `${preset.factions.a.id}@${preset.factions.b.id}`,
    mode: "preset",
    presetName: preset.name,
    factions: {
      a: { id: preset.factions.a.id, name: preset.factions.a.name },
      b: { id: preset.factions.b.id, name: preset.factions.b.name },
    },
  };
}

// Lists "Any faction (default)" followed by canonical preset pairs.
export function listEditorMatchupOptions(): EditorMatchupOption[] {
  const catalog = ShippedCatalog.instance;
  const presets = catalog.listMatchupPresets();
  const out: EditorMatchupOption[] = [
    {
      key: "any",
      label: "Any faction (default)",
      group: "default",
      factions: null,
    },
  ];
  for (const preset of presets) {
    out.push({
      key: `${preset.factions.a.id}@${preset.factions.b.id}`,
      label: `${preset.name} (${preset.factions.a.name} vs ${preset.factions.b.name})`,
      group: "preset",
      factions: preset.factions,
    });
  }
  return out;
}

// Owner and capital of every world for the active matchup key; a capital an era matchup configures carries over (see `resolveMatchupControl`).
export function getEffectiveControlMap(
  draft: EditorGalaxyDraft,
  matchupKey = "any",
): Map<string, ControlRow> {
  const rows = new Map<string, ControlRow>();
  const factions = matchupFactions(matchupKey);
  if (!factions) {
    for (const p of draft.planets) {
      rows.set(p.id, p.capturable ? { owner: p.owner, capital: p.capital } : { owner: null, capital: undefined });
    }
    return rows;
  }
  const resolved = resolveMatchupControl(
    draft.planets.map((p) => (p.capturable ? p : { ...p, owner: null, capital: undefined })),
    draft.matchups,
    factions,
  ).rows;
  for (const p of draft.planets) {
    rows.set(p.id, p.capturable ? resolved.get(p.id)! : { owner: null, capital: undefined });
  }
  return rows;
}

// Splits an editor matchup key into its two faction ids; null for "any" or a malformed key.
function matchupFactions(matchupKey: string): { a: string; b: string } | null {
  if (!matchupKey || matchupKey === "any") return null;
  const [a, b] = matchupKey.split("@");
  return a && b && a !== b ? { a, b } : null;
}

// Resolves a planet's effective owner and capital for the active matchup key ("any" or "<factionA>@<factionB>").
export function getEffectivePlanetControl(
  draft: EditorGalaxyDraft,
  planet: EditorPlanet,
  matchupKey = "any",
): { owner: GalaxySide | null; capital: GalaxySide | undefined; customized: boolean } {
  if (!planet.capturable) return { owner: null, capital: undefined, customized: false };
  if (!matchupFactions(matchupKey)) {
    return { owner: planet.owner, capital: planet.capital, customized: false };
  }
  const row = getEffectiveControlMap(draft, matchupKey).get(planet.id)!;
  return { ...row, customized: Boolean(draft.matchups[matchupKey]?.planets[planet.id]) };
}

// Resolves effective fleet start planets for the active matchup key.
export function getEffectiveFleetStart(
  draft: EditorGalaxyDraft,
  matchupKey = "any",
): { a: string; b: string } {
  if (!matchupKey || matchupKey === "any") return draft.fleetStart;
  const fs = draft.matchups[matchupKey]?.fleetStart;
  return {
    a: fs?.a ?? draft.fleetStart.a,
    b: fs?.b ?? draft.fleetStart.b,
  };
}

// Updates a side's fleet start planet on either the base galaxy ("any") or the active matchup override.
export function setDraftFleetStart(
  draft: EditorGalaxyDraft,
  side: GalaxySide,
  planetId: string,
  matchupKey = "any",
): EditorGalaxyDraft {
  if (!matchupKey || matchupKey === "any") {
    return {
      ...draft,
      fleetStart: { ...draft.fleetStart, [side]: planetId },
    };
  }
  const cur = draft.matchups[matchupKey] ?? { planets: {} };
  const nextFs = { ...cur.fleetStart, [side]: planetId };
  return {
    ...draft,
    matchups: {
      ...draft.matchups,
      [matchupKey]: {
        ...cur,
        fleetStart: nextFs,
      },
    },
  };
}

// Clears all matchup-specific overrides for `matchupKey` so it inherits the Any-faction defaults.
export function clearMatchupOverride(
  draft: EditorGalaxyDraft,
  matchupKey: string,
): EditorGalaxyDraft {
  if (!matchupKey || matchupKey === "any" || !draft.matchups[matchupKey]) return draft;
  const next = { ...draft.matchups };
  delete next[matchupKey];
  return { ...draft, matchups: next };
}

// Clears one planet's matchup-specific override so it inherits the Any-faction default.
export function clearPlanetMatchupOverride(
  draft: EditorGalaxyDraft,
  planetId: string,
  matchupKey: string,
): EditorGalaxyDraft {
  if (!matchupKey || matchupKey === "any") return draft;
  const cur = draft.matchups[matchupKey];
  if (!cur || !cur.planets[planetId]) return draft;
  const nextPlanets = { ...cur.planets };
  delete nextPlanets[planetId];
  const nextMatchups = { ...draft.matchups };
  if (Object.keys(nextPlanets).length === 0 && !cur.fleetStart?.a && !cur.fleetStart?.b) {
    delete nextMatchups[matchupKey];
  } else {
    nextMatchups[matchupKey] = { ...cur, planets: nextPlanets };
  }
  return { ...draft, matchups: nextMatchups };
}

// Finds any existing capital planet for `side` in the active matchup context (excluding `excludePlanetId`).
export function findExistingCapitalForSide(
  draft: EditorGalaxyDraft,
  side: GalaxySide,
  matchupKey = "any",
  excludePlanetId?: string,
): EditorPlanet | undefined {
  const control = getEffectiveControlMap(draft, matchupKey);
  return draft.planets.find((p) => p.id !== excludePlanetId && control.get(p.id)?.capital === side);
}

// Converts any label into a valid lowercase kebab-case slug.
export function slugifyId(name: string, fallback = "galaxy"): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || fallback;
}

// Picks a kebab-case slug that does not collide with `taken`.
export function uniqueSlug(baseName: string, taken: ReadonlySet<string>, fallback = "item"): string {
  const base = slugifyId(baseName, fallback);
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

// Rounds coordinates and radii cleanly for readable JSON output.
export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

// Rounds decimal probabilities cleanly to avoid IEEE-754 drift.
export function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

// Normalizes arbitrary positive battle weights into decimal probabilities summing cleanly to 1.
export function normalizeProbabilitiesToOne(
  options: readonly { map: string; gamemode: string; weight: number }[],
): { map: string; gamemode: string; weight: number }[] {
  const n = options.length;
  if (n === 0) return [];
  if (n === 1) return [{ ...options[0]!, weight: 1 }];
  const sum = options.reduce((acc, o) => acc + (Number.isFinite(o.weight) && o.weight > 0 ? o.weight : 0), 0);
  if (sum > 0 && Math.abs(sum - 1) <= 1e-4 && options.every((o) => Number.isFinite(o.weight) && o.weight > 0)) {
    return options.map((o) => ({ map: o.map, gamemode: o.gamemode, weight: round4(o.weight) }));
  }
  if (sum <= 0) {
    const probs = uniformProbabilities(n);
    return options.map((o, idx) => ({ map: o.map, gamemode: o.gamemode, weight: probs[idx] ?? 1 / n }));
  }
  const hundredthsRaw = options.map((o) => Math.max(1, (Math.max(0, o.weight) / sum) * 100));
  const floored = hundredthsRaw.map((v) => Math.max(1, Math.floor(v)));
  let diff = 100 - floored.reduce((a, b) => a + b, 0);
  const order = hundredthsRaw
    .map((v, idx) => ({ idx, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac);
  let cursor = 0;
  while (diff !== 0 && order.length > 0) {
    const targetIdx = order[cursor % order.length]!.idx;
    if (diff > 0) {
      floored[targetIdx]! += 1;
      diff -= 1;
    } else if (floored[targetIdx]! > 1) {
      floored[targetIdx]! -= 1;
      diff += 1;
    }
    cursor += 1;
    if (cursor > n * 200) break;
  }
  return options.map((o, idx) => ({
    map: o.map,
    gamemode: o.gamemode,
    weight: (floored[idx] ?? 1) / 100,
  }));
}

// Converts a normalized battle link into plain-English editor form (with 0..1 probabilities).
function fromNormalizedBattle(link: NormalizedBattleLink): EditorBattleSpec {
  if (link.kind === "fixed") {
    return { kind: "fixed", map: link.mapName, gamemode: link.modeName };
  }
  return {
    kind: "weighted",
    options: normalizeProbabilitiesToOne(
      link.options.map((o) => ({
        map: o.mapName,
        gamemode: o.modeName,
        weight: o.weight,
      })),
    ),
  };
}

// Converts a battle spec into clean plain-English `.galaxy.json` object syntax, each match with its era fallbacks.
function toJsonBattle(link: EditorBattleSpec, fallbacks: EditorPlanet["eraFallbacks"]): unknown {
  const match = (map: string, gamemode: string) => {
    const eras = fallbacks?.[matchKey(map, gamemode)];
    return { map, gamemode, ...(eras && Object.keys(eras).length > 0 ? { eraFallbacks: eras } : {}) };
  };
  if (link.kind === "fixed") {
    return match(link.map, link.gamemode);
  }
  return {
    options: link.options.map((o) => ({ ...match(o.map, o.gamemode), weight: round4(o.weight) })),
  };
}

// Identifies one match by its Kyber ids, so alias spellings share their fallbacks.
export function matchKey(map: string, gamemode: string): string {
  const resolved = MapCatalog.instance.resolve(map, gamemode);
  return resolved ? `${resolved.map}|${resolved.mode}` : `${map}|${gamemode}`.toLowerCase();
}

// Groups a parsed planet's era fallbacks by the match they stand in for.
function fromNormalizedFallbacks(rows: readonly EraFallback[] | undefined): EditorPlanet["eraFallbacks"] {
  if (!rows?.length) return undefined;
  const out: NonNullable<EditorPlanet["eraFallbacks"]> = {};
  for (const row of rows) {
    const key = matchKey(row.match.mapName, row.match.modeName);
    out[key] = { ...out[key], [row.era]: { map: row.battle.mapName, gamemode: row.battle.modeName } };
  }
  return out;
}

// Sets or clears (`null`) what one era plays instead of a planet's match.
export function setEraFallback(
  draft: EditorGalaxyDraft,
  planetId: string,
  match: { map: string; gamemode: string },
  era: Era,
  pair: { map: string; gamemode: string } | null,
): EditorGalaxyDraft {
  const key = matchKey(match.map, match.gamemode);
  return {
    ...draft,
    planets: draft.planets.map((p) => {
      if (p.id !== planetId) return p;
      const eras = { ...p.eraFallbacks?.[key] };
      if (pair) eras[era] = { map: pair.map, gamemode: pair.gamemode };
      else delete eras[era];
      const eraFallbacks = { ...p.eraFallbacks, [key]: eras };
      if (Object.keys(eras).length === 0) delete eraFallbacks[key];
      return { ...p, eraFallbacks };
    }),
  };
}

// Carries a match's fallbacks over when the match itself is swapped for another.
export function moveEraFallbacks(
  fallbacks: EditorPlanet["eraFallbacks"],
  from: { map: string; gamemode: string },
  to: { map: string; gamemode: string },
): EditorPlanet["eraFallbacks"] {
  const fromKey = matchKey(from.map, from.gamemode);
  const eras = fallbacks?.[fromKey];
  if (!eras) return fallbacks;
  const next = { ...fallbacks };
  delete next[fromKey];
  next[matchKey(to.map, to.gamemode)] = eras;
  return next;
}

// Returns the primary `{ map, gamemode }` summary for display and recommended sorting.
export function primaryBattlePair(spec?: EditorBattleSpec): { map: string; gamemode: string } | null {
  if (!spec) return null;
  if (spec.kind === "fixed") return { map: spec.map, gamemode: spec.gamemode };
  const first = spec.options[0];
  return first ? { map: first.map, gamemode: first.gamemode } : null;
}

// Reads a planet's battle spec into mutable `{ map, gamemode, weight }` options without mutating user-edited weights.
export function battleOptionsList(
  spec?: EditorBattleSpec,
): { map: string; gamemode: string; weight: number }[] {
  if (!spec) return [];
  if (spec.kind === "fixed") {
    return [{ map: spec.map, gamemode: spec.gamemode, weight: 1 }];
  }
  if (spec.options.length === 1) {
    return [{ map: spec.options[0]!.map, gamemode: spec.options[0]!.gamemode, weight: 1 }];
  }
  return spec.options.map((o) => ({
    map: o.map,
    gamemode: o.gamemode,
    weight: o.weight,
  }));
}

// Validates that multi-match probabilities are positive and sum to 1 within floating tolerance.
export function validateBattleProbabilities(
  options: readonly { weight: number }[],
): { valid: boolean; sum: number; error: string | null } {
  if (options.length <= 1) {
    return { valid: true, sum: options.length === 1 ? 1 : 0, error: null };
  }
  let sum = 0;
  let hasNonPositive = false;
  for (const o of options) {
    if (!Number.isFinite(o.weight) || o.weight <= 0) {
      hasNonPositive = true;
    } else {
      sum += o.weight;
    }
  }
  const roundedSum = round4(sum);
  if (hasNonPositive) {
    return {
      valid: false,
      sum: roundedSum,
      error: "Each probability must be greater than 0.",
    };
  }
  if (Math.abs(sum - 1) > 1e-4) {
    return {
      valid: false,
      sum: roundedSum,
      error: `Probabilities must sum to 1 (currently ${roundedSum}).`,
    };
  }
  return { valid: true, sum: roundedSum, error: null };
}

// Converts a non-empty list of `{ map, gamemode, weight }` options back into an `EditorBattleSpec`.
export function optionsToBattleSpec(
  options: readonly { map: string; gamemode: string; weight: number }[],
): EditorBattleSpec {
  if (options.length <= 1) {
    const first = options[0] ?? { map: "Tatooine", gamemode: "Galactic Assault", weight: 1 };
    return { kind: "fixed", map: first.map, gamemode: first.gamemode };
  }
  return {
    kind: "weighted",
    options: options.map((o) => ({
      map: o.map,
      gamemode: o.gamemode,
      weight: Number.isFinite(o.weight) ? round4(Math.max(0, o.weight)) : 0,
    })),
  };
}

// Equalizes all options in a planet's match distribution so their decimal probabilities sum cleanly to 1.
export function equalizeBattleOptions(
  options: readonly { map: string; gamemode: string; weight: number }[],
): { map: string; gamemode: string; weight: number }[] {
  const probs = uniformProbabilities(options.length);
  return options.map((o, idx) => ({
    map: o.map,
    gamemode: o.gamemode,
    weight: probs[idx] ?? 1,
  }));
}

// Appends a match pair to a planet's options and normalizes all probabilities to sum cleanly to 1.
export function addBattleOption(
  options: readonly { map: string; gamemode: string; weight: number }[],
  pair: { map: string; gamemode: string },
): { map: string; gamemode: string; weight: number }[] {
  const dup = options.some(
    (o) =>
      o.map.toLowerCase() === pair.map.toLowerCase() &&
      o.gamemode.toLowerCase() === pair.gamemode.toLowerCase(),
  );
  if (dup) return [...options];
  const n = options.length;
  if (n === 0) return [{ ...pair, weight: 1 }];
  const share = 1 / (n + 1);
  const check = validateBattleProbabilities(options);
  if (!check.valid) {
    return equalizeBattleOptions([...options, { ...pair, weight: share }]);
  }
  return normalizeProbabilitiesToOne([
    ...options.map((o) => ({ ...o, weight: o.weight * (1 - share) })),
    { ...pair, weight: share },
  ]);
}

// Removes a match option by index and renormalizes the remaining probabilities to sum cleanly to 1.
export function removeBattleOption(
  options: readonly { map: string; gamemode: string; weight: number }[],
  removeIndex: number,
): { map: string; gamemode: string; weight: number }[] {
  const remaining = options.filter((_, i) => i !== removeIndex);
  if (remaining.length <= 1) {
    return remaining.map((o) => ({ ...o, weight: 1 }));
  }
  return normalizeProbabilitiesToOne(remaining);
}

// Bonus types with no shop item target.
const ITEMLESS_BONUS_TYPES: ReadonlySet<PlanetBonus["type"]> = new Set(["battle-income", "shipyard", "trade-hub"]);

// Editor names of the bonus types with no shop item target, for conflict messages.
const ITEMLESS_BONUS_NAMES: Partial<Record<PlanetBonus["type"], string>> = {
  "battle-income": "Battle income",
  shipyard: "Shipyard",
  "trade-hub": "Trade hub",
};

// Stable target identity key (type + optional itemId, independent of faction scope).
export function bonusDuplicateKey(bonus: PlanetBonus): string {
  return "itemId" in bonus ? `${bonus.type}:${bonus.itemId}` : bonus.type;
}

// True when two optional faction scopes share at least one faction (omitted scope covers all factions).
export function bonusScopesOverlap(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined,
): boolean {
  if (!a || a.length === 0 || !b || b.length === 0) return true;
  return a.some((id) => b.includes(id));
}

// Returns a human-readable reason if `candidate` conflicts with an already-applied bonus on the world, else null.
export function findBonusConflict(
  existing: readonly PlanetBonus[],
  candidate: PlanetBonus,
  itemLabel?: string,
): string | null {
  const key = bonusDuplicateKey(candidate);
  const clash = existing.some(
    (b) => bonusDuplicateKey(b) === key && bonusScopesOverlap(b.factions, candidate.factions),
  );
  if (!clash) return null;
  if (!("itemId" in candidate)) {
    return `Only one ${ITEMLESS_BONUS_NAMES[candidate.type] ?? candidate.type} bonus is allowed per world for overlapping factions.`;
  }
  const label = itemLabel ?? candidate.itemId;
  if (candidate.type === "grant") return `${label} is already granted on this world.`;
  if (candidate.type === "recruitment-center") return `${label} already has a recruitment center on this world.`;
  if (candidate.type === "unlock") return `${label} is already unlocked by this world.`;
  return `${label} already has a shop discount on this world.`;
}

// Shop category whose shared ids name one hero across eras (Chewbacca, Yoda, Palpatine).
const HERO_GROUP = "heroes";

// Every faction whose catalog carries the hero `id`, in catalog order.
function heroFactions(id: string, options: readonly BonusItemOption[]): string[] {
  return options
    .filter((o) => o.id === id && o.group === HERO_GROUP && o.factionId !== null)
    .map((o) => o.factionId!);
}

// Resolves whether a bonus target locks its faction scope automatically (e.g., Death Trooper -> Galactic Empire, Chewbacca -> every faction with him).
export function resolveBonusAutoScope(
  type: PlanetBonus["type"],
  itemKeyOrId: string,
  options: readonly BonusItemOption[] = listBonusItemOptions(),
): { locked: boolean; factions: string[] | undefined } {
  if (ITEMLESS_BONUS_TYPES.has(type)) {
    return { locked: false, factions: undefined };
  }
  const byKey = options.find((o) => o.key === itemKeyOrId);
  const matches = byKey ? [byKey] : options.filter((o) => o.id === itemKeyOrId && o.factionId !== null);
  const hero = matches.find((o) => o.group === HERO_GROUP && o.factionId !== null);
  if (hero) {
    return { locked: true, factions: heroFactions(hero.id, options) };
  }
  if (matches.length === 1 && matches[0]!.factionId) {
    return { locked: true, factions: [matches[0]!.factionId] };
  }
  return { locked: false, factions: undefined };
}

// Lava has no BF2 planet preset, so lava worlds borrow these red maps.
const LAVA_STAND_IN_MAPS: readonly string[] = ["Geonosis", "Kessel", "Death Star II"];

// Ground maps a generic world of `look` may borrow: the BF2 planet presets of that look, or the lava stand-ins.
export function bf2MapsForLook(look: PlanetPreset["look"]): string[] {
  const own = BF2_PLANET_PRESETS.filter((p) => p.look === look && p.battleMap).map((p) => p.battleMap!);
  const pool = look === "lava" ? [...LAVA_STAND_IN_MAPS] : own;
  return pool.filter((map) => uniformBattleOptionsForBf2Map(map).length > 0);
}

// Picks one random BF2 map of `look` for a generic world, or undefined when none has ground modes.
export function randomBf2MapForLook(look: PlanetLook): string | undefined {
  const pool = bf2MapsForLook(look);
  if (pool.length === 0) return undefined;
  return pool[Math.floor(Math.random() * pool.length)];
}

// Battle spec for a new world: a BF2 planet keeps its own map; a generic world of a type gets a random BF2 map of that type. Modes are equal-weight.
export function presetBattleSpec(preset: PlanetPreset): EditorBattleSpec | undefined {
  if (!preset.capturable) return undefined;
  const map = preset.battleMap ?? (preset.look ? randomBf2MapForLook(preset.look) : undefined);
  if (map) {
    const opts = uniformBattleOptionsForBf2Map(map);
    if (opts.length > 0) return optionsToBattleSpec(opts);
  }
  if (preset.defaultBattle) {
    return { kind: "fixed", ...preset.defaultBattle };
  }
  return { kind: "fixed", map: "Tatooine", gamemode: "Galactic Assault" };
}

// Creates a minimal valid two-planet custom galaxy draft ready for editing.
export function createBlankGalaxyDraft(
  existingIds: ReadonlySet<string> = new Set(),
  shippedIds: ReadonlySet<string> = new Set(),
): EditorGalaxyDraft {
  const blocked = new Set([...existingIds, ...shippedIds]);
  const id = uniqueSlug("custom-galaxy", blocked, "custom-galaxy");
  const suffix = id === "custom-galaxy" ? "" : ` ${id.replace("custom-galaxy-", "")}`;
  return {
    id,
    name: `Custom Galaxy${suffix}`,
    description: "Custom galactic conquest map.",
    planetScale: GALAXY_PLANET_SCALE_DEFAULT,
    cameraZoom: GALAXY_CAMERA_ZOOM_DEFAULT,
    planets: [
      {
        id: "yavin4",
        name: "Yavin 4",
        capturable: true,
        owner: "a",
        capital: "a",
        x: -10,
        z: 0,
        radius: 0.65,
        look: "jungle",
        blurb: "Faction A forward staging base.",
        winMultiplier: 1,
        lossMultiplier: 1.5,
        bonuses: [],
        battle: { kind: "fixed", map: "Yavin 4", gamemode: "Galactic Assault" },
      },
      {
        id: "coruscant",
        name: "Coruscant",
        capturable: true,
        owner: "b",
        capital: "b",
        x: 10,
        z: 0,
        radius: 0.65,
        look: "city",
        blurb: "Faction B Core fortress world.",
        winMultiplier: 1,
        lossMultiplier: 1.5,
        bonuses: [],
        battle: { kind: "fixed", map: "Naboo", gamemode: "Galactic Assault" },
      },
    ],
    lanes: [["yavin4", "coruscant"]],
    fleetStart: { a: "yavin4", b: "coruscant" },
    matchups: {},
    spaceBattle: { kind: "fixed", map: "Fondor", gamemode: "Starfighter Assault" },
    fallbackBattle: { map: "Tatooine", gamemode: "Galactic Assault" },
  };
}

// Hydrates an editable draft from a normalized shipped or user galaxy definition.
export function draftFromDefinition(
  def: NormalizedGalaxyDefinition,
  options?: {
    cloneAsUser?: boolean;
    existingIds?: ReadonlySet<string>;
    shippedIds?: ReadonlySet<string>;
  },
): EditorGalaxyDraft {
  const clone = options?.cloneAsUser ?? false;
  let id = def.id;
  let name = def.name;
  if (clone) {
    const blocked = new Set([...(options?.existingIds ?? []), ...(options?.shippedIds ?? [])]);
    id = uniqueSlug(`${def.id}-custom`, blocked, "custom-galaxy");
    name = `${def.name} Custom`;
  }
  const matchups: Record<string, EditorMatchupOverride> = {};
  if (def.matchups) {
    for (const [k, m] of Object.entries(def.matchups)) {
      matchups[k] = {
        planets: structuredClone(m.planets),
        ...(m.fleetStart ? { fleetStart: { ...m.fleetStart } } : {}),
      };
    }
  }
  return {
    id,
    name,
    description: def.description ?? "",
    planetScale: def.planetScale ?? GALAXY_PLANET_SCALE_DEFAULT,
    cameraZoom: def.cameraZoom ?? GALAXY_CAMERA_ZOOM_DEFAULT,
    planets: def.planets.map((p) => ({
      id: p.id,
      name: p.name,
      capturable: p.capturable,
      owner: p.owner,
      capital: p.capital,
      x: p.layout.x,
      z: p.layout.z,
      radius: p.layout.radius,
      look: p.capturable ? p.layout.look : undefined,
      blurb: p.layout.blurb,
      hero: p.hero,
      seed: p.layout.seed,
      relief: p.layout.relief,
      erosionColor: p.layout.erosionColor,
      clouds: p.layout.clouds,
      lights: p.layout.lights,
      tilt: p.layout.tilt,
      winMultiplier: p.winMultiplier,
      lossMultiplier: p.lossMultiplier,
      bonuses: structuredClone(p.bonuses),
      battle: p.battle ? fromNormalizedBattle(p.battle) : undefined,
      eraFallbacks: fromNormalizedFallbacks(p.eraFallbacks),
      fallbackBattle: p.fallbackBattle
        ? { map: p.fallbackBattle.mapName, gamemode: p.fallbackBattle.modeName }
        : undefined,
    })),
    lanes: def.lanes.map(([a, b]) => [a, b]),
    fleetStart: { ...def.fleetStart },
    matchups,
    spaceBattle: fromNormalizedBattle(def.spaceBattle),
    fallbackBattle: def.fallbackBattle
      ? { map: def.fallbackBattle.mapName, gamemode: def.fallbackBattle.modeName }
      : undefined,
  };
}

// Builds an editor planet from a curated Star Wars preset at `(x, z)`.
export function planetFromPreset(
  preset: PlanetPreset,
  x: number,
  z: number,
  existingPlanets: readonly EditorPlanet[],
): EditorPlanet {
  const taken = new Set(existingPlanets.map((p) => p.id));
  const id = uniqueSlug(preset.id, taken, "world");
  return {
    id,
    name: preset.name,
    capturable: preset.capturable,
    owner: null,
    x: round2(x),
    z: round2(z),
    radius: preset.radius,
    look: preset.capturable ? preset.look : undefined,
    blurb: preset.blurb,
    hero: preset.hero,
    winMultiplier: preset.capturable ? 0.6 : 0,
    lossMultiplier: preset.capturable ? 1 : 0,
    bonuses: [],
    battle: presetBattleSpec(preset),
  };
}

// Applies a preset's identity, biome, size, blurb, and default battle onto an existing planet.
export function applyPresetFields(planet: EditorPlanet, preset: PlanetPreset): EditorPlanet {
  return {
    ...planet,
    name: preset.name,
    capturable: preset.capturable,
    owner: preset.capturable ? planet.owner : null,
    capital: preset.capturable ? planet.capital : undefined,
    look: preset.capturable ? preset.look : undefined,
    radius: preset.radius,
    blurb: preset.blurb,
    hero: preset.hero,
    bonuses: preset.capturable ? planet.bonuses : [],
    winMultiplier: preset.capturable ? (planet.winMultiplier || 0.6) : 0,
    lossMultiplier: preset.capturable ? (planet.lossMultiplier || 1) : 0,
    battle: presetBattleSpec(preset),
    fallbackBattle: preset.capturable ? planet.fallbackBattle : undefined,
    eraFallbacks: undefined,
  };
}

// Nudges `(x, z)` out of any overlapping planet within `PLANET_LAYOUT_MIN_SEPARATION`.
export function nonOverlappingCoords(
  x: number,
  z: number,
  planets: readonly EditorPlanet[],
  ignoreId?: string,
): { x: number; z: number } {
  let nx = round2(x);
  let nz = round2(z);
  const minSep = PLANET_LAYOUT_MIN_SEPARATION + 0.15;
  for (let attempt = 0; attempt < 16; attempt += 1) {
    const clash = planets.find(
      (p) => p.id !== ignoreId && Math.hypot(p.x - nx, p.z - nz) < minSep,
    );
    if (!clash) break;
    const dx = nx - clash.x;
    const dz = nz - clash.z;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) {
      nx = round2(clash.x + minSep * Math.cos(attempt * 0.9));
      nz = round2(clash.z + minSep * Math.sin(attempt * 0.9));
    } else {
      nx = round2(clash.x + (dx / len) * minSep);
      nz = round2(clash.z + (dz / len) * minSep);
    }
  }
  return { x: nx, z: nz };
}

// Toggles an undirected hyperlane `[a, b]` on the draft.
export function toggleDraftLane(draft: EditorGalaxyDraft, a: string, b: string): EditorGalaxyDraft {
  if (a === b) return draft;
  const exists = draft.lanes.some(([u, v]) => (u === a && v === b) || (u === b && v === a));
  const lanes = exists
    ? draft.lanes.filter(([u, v]) => !((u === a && v === b) || (u === b && v === a)))
    : [...draft.lanes, [a, b] as [string, string]];
  return { ...draft, lanes };
}

// True when a planet is a fleet start on the base galaxy or in any matchup; fleets cannot start on a waypoint.
export function isFleetStartPlanet(draft: EditorGalaxyDraft, planetId: string): boolean {
  if (draft.fleetStart.a === planetId || draft.fleetStart.b === planetId) return true;
  return Object.values(draft.matchups).some((m) => m.fleetStart?.a === planetId || m.fleetStart?.b === planetId);
}

// Turns a world into a waypoint (no owner, capital, type, surface tuning, hero, or matchup overrides) or back into a world of the blank type with a battle.
export function setPlanetWaypoint(draft: EditorGalaxyDraft, planetId: string, waypoint: boolean): EditorGalaxyDraft {
  const planet = draft.planets.find((p) => p.id === planetId);
  if (!planet || planet.capturable !== waypoint) return draft;
  if (!waypoint) {
    const typePreset = PLANET_TYPE_PRESETS[0]!;
    const battle = planet.battle ?? presetBattleSpec(typePreset);
    return {
      ...draft,
      planets: draft.planets.map((p) =>
        p.id === planetId
          ? {
              ...p,
              capturable: true,
              look: typePreset.look,
              winMultiplier: p.winMultiplier || 0.6,
              lossMultiplier: p.lossMultiplier || 1,
              battle: battle ?? { kind: "fixed", map: "Tatooine", gamemode: "Galactic Assault" },
            }
          : p,
      ),
    };
  }
  if (isFleetStartPlanet(draft, planetId)) return draft;
  const matchups: Record<string, EditorMatchupOverride> = {};
  for (const [key, m] of Object.entries(draft.matchups)) {
    const nextPlanets = { ...m.planets };
    delete nextPlanets[planetId];
    if (Object.keys(nextPlanets).length > 0 || m.fleetStart?.a || m.fleetStart?.b) {
      matchups[key] = { ...m, planets: nextPlanets };
    }
  }
  return {
    ...draft,
    matchups,
    planets: draft.planets.map((p) =>
      p.id === planetId
        ? {
            ...p,
            capturable: false,
            owner: null,
            capital: undefined,
            look: undefined,
            hero: undefined,
            eraFallbacks: undefined,
            seed: undefined,
            relief: undefined,
            erosionColor: undefined,
            clouds: undefined,
            lights: undefined,
            tilt: undefined,
            winMultiplier: 0,
            lossMultiplier: 0,
          }
        : p,
    ),
  };
}

// Deletes one planet, pruning its connected lanes, matchup overrides, and updating fleet starts cleanly.
export function removeDraftPlanet(draft: EditorGalaxyDraft, planetId: string): EditorGalaxyDraft {
  const planets = draft.planets.filter((p) => p.id !== planetId);
  const lanes = draft.lanes.filter(([u, v]) => u !== planetId && v !== planetId);
  const fallbackId = planets[0]?.id ?? "";
  const matchups: Record<string, EditorMatchupOverride> = {};
  for (const [key, m] of Object.entries(draft.matchups)) {
    const nextPlanets = { ...m.planets };
    delete nextPlanets[planetId];
    const nextFs = m.fleetStart
      ? {
          ...(m.fleetStart.a && m.fleetStart.a !== planetId ? { a: m.fleetStart.a } : {}),
          ...(m.fleetStart.b && m.fleetStart.b !== planetId ? { b: m.fleetStart.b } : {}),
        }
      : undefined;
    if (Object.keys(nextPlanets).length > 0 || (nextFs && (nextFs.a || nextFs.b))) {
      matchups[key] = {
        planets: nextPlanets,
        ...(nextFs && (nextFs.a || nextFs.b) ? { fleetStart: nextFs } : {}),
      };
    }
  }
  return {
    ...draft,
    planets,
    lanes,
    fleetStart: {
      a: draft.fleetStart.a === planetId ? fallbackId : draft.fleetStart.a,
      b: draft.fleetStart.b === planetId ? fallbackId : draft.fleetStart.b,
    },
    matchups,
  };
}

// Connects any isolated graph components via shortest Euclidean pairs.
export function autoLinkDisconnected(draft: EditorGalaxyDraft): EditorGalaxyDraft {
  if (draft.planets.length < 2) return draft;
  let lanes = [...draft.lanes];
  const ids = draft.planets.map((p) => p.id);
  const byId = new Map(draft.planets.map((p) => [p.id, p]));

  function components(): Set<string>[] {
    const adj = new Map<string, Set<string>>();
    for (const id of ids) adj.set(id, new Set());
    for (const [u, v] of lanes) {
      adj.get(u)?.add(v);
      adj.get(v)?.add(u);
    }
    const seen = new Set<string>();
    const groups: Set<string>[] = [];
    for (const id of ids) {
      if (seen.has(id)) continue;
      const comp = new Set<string>();
      const queue = [id];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        if (seen.has(cur)) continue;
        seen.add(cur);
        comp.add(cur);
        for (const nxt of adj.get(cur) ?? []) {
          if (!seen.has(nxt)) queue.push(nxt);
        }
      }
      groups.push(comp);
    }
    return groups;
  }

  let comps = components();
  while (comps.length > 1) {
    const root = comps[0]!;
    let bestPair: [string, string] | null = null;
    let bestDist = Infinity;
    for (const aId of root) {
      const pa = byId.get(aId)!;
      for (let i = 1; i < comps.length; i += 1) {
        for (const bId of comps[i]!) {
          const pb = byId.get(bId)!;
          const d = Math.hypot(pa.x - pb.x, pa.z - pb.z);
          if (d < bestDist) {
            bestDist = d;
            bestPair = [aId, bId];
          }
        }
      }
    }
    if (!bestPair) break;
    lanes = [...lanes, bestPair];
    comps = components();
  }
  return { ...draft, lanes };
}

// Updates a planet's starting owner on either the base galaxy ("any") or the active matchup override, clearing incompatible capitals.
export function setPlanetOwner(
  draft: EditorGalaxyDraft,
  planetId: string,
  owner: GalaxySide | null,
  matchupKey = "any",
): EditorGalaxyDraft {
  if (!matchupKey || matchupKey === "any") {
    return {
      ...draft,
      planets: draft.planets.map((p) => {
        if (p.id !== planetId) return p;
        const nextOwner = p.capturable ? owner : null;
        return {
          ...p,
          owner: nextOwner,
          capital: p.capital && p.capital === nextOwner ? p.capital : undefined,
        };
      }),
    };
  }
  const planet = draft.planets.find((p) => p.id === planetId);
  if (!planet || !planet.capturable) return draft;
  const curMatchup = draft.matchups[matchupKey] ?? { planets: {} };
  const curEff = getEffectivePlanetControl(draft, planet, matchupKey);
  const entry = curMatchup.planets[planetId] ?? {};
  // A capital the planet loses with its owner stays lost here instead of reappearing from the base map or an era matchup.
  const losesCapital = curEff.capital !== undefined && curEff.capital !== owner;
  const nextPlanets: Record<string, EditorMatchupPlanetOverride> = {
    ...curMatchup.planets,
    [planetId]: { ...entry, owner, ...(losesCapital ? { capital: null } : {}) },
  };
  return {
    ...draft,
    matchups: {
      ...draft.matchups,
      [matchupKey]: {
        ...curMatchup,
        planets: nextPlanets,
      },
    },
  };
}

// Gives every listed world one owner (or none) on the base galaxy or the active matchup, as one draft change.
export function setPlanetsOwner(
  draft: EditorGalaxyDraft,
  planetIds: readonly string[],
  owner: GalaxySide | null,
  matchupKey = "any",
): EditorGalaxyDraft {
  const ids = new Set(planetIds);
  const targets = draft.planets.filter((p) => p.capturable && ids.has(p.id));
  return targets.reduce((cur, p) => setPlanetOwner(cur, p.id, owner, matchupKey), draft);
}

function otherSide(side: GalaxySide): GalaxySide {
  return side === "a" ? "b" : "a";
}

// Swaps Faction A and Faction B on every world (capitals and fleet starts go with their side; neutral stays neutral).
export function swapSideOwnership(draft: EditorGalaxyDraft, matchupKey = "any"): EditorGalaxyDraft {
  if (!matchupFactions(matchupKey)) {
    return {
      ...draft,
      planets: draft.planets.map((p) =>
        p.capturable
          ? {
              ...p,
              owner: p.owner ? otherSide(p.owner) : null,
              capital: p.capital ? otherSide(p.capital) : undefined,
            }
          : p,
      ),
      fleetStart: { a: draft.fleetStart.b, b: draft.fleetStart.a },
    };
  }
  const control = getEffectiveControlMap(draft, matchupKey);
  const cur = draft.matchups[matchupKey] ?? { planets: {} };
  const planets: Record<string, EditorMatchupPlanetOverride> = { ...cur.planets };
  for (const p of draft.planets) {
    const eff = control.get(p.id);
    if (!p.capturable || !eff) continue;
    const entry = planets[p.id] ?? {};
    const hadCapital = p.capital !== undefined || entry.capital !== undefined;
    planets[p.id] = {
      ...entry,
      owner: eff.owner ? otherSide(eff.owner) : null,
      // A capital that does not apply here is pinned off so the swap cannot bring it back from the base map.
      ...(eff.capital ? { capital: otherSide(eff.capital) } : hadCapital ? { capital: null } : {}),
    };
  }
  const fleet = getEffectiveFleetStart(draft, matchupKey);
  return {
    ...draft,
    matchups: {
      ...draft.matchups,
      [matchupKey]: { ...cur, planets, fleetStart: { a: fleet.b, b: fleet.a } },
    },
  };
}

// Assigns or clears one side's capital planet on either the base galaxy ("any") or the active matchup override.
export function setPlanetCapital(
  draft: EditorGalaxyDraft,
  planetId: string,
  capital: GalaxySide | undefined,
  matchupKey = "any",
): EditorGalaxyDraft {
  if (!matchupKey || matchupKey === "any") {
    return {
      ...draft,
      planets: draft.planets.map((p) => {
        if (p.id === planetId) {
          if (!p.capturable) return { ...p, capital: undefined };
          return {
            ...p,
            capital,
            owner: capital ?? p.owner,
          };
        }
        if (capital && p.capital === capital) {
          return { ...p, capital: undefined };
        }
        return p;
      }),
    };
  }
  const planet = draft.planets.find((p) => p.id === planetId);
  if (!planet || !planet.capturable) return draft;
  const curMatchup = draft.matchups[matchupKey] ?? { planets: {} };
  const nextPlanets: Record<string, EditorMatchupPlanetOverride> = { ...curMatchup.planets };

  if (capital) {
    const control = getEffectiveControlMap(draft, matchupKey);
    for (const p of draft.planets) {
      if (p.id !== planetId && control.get(p.id)?.capital === capital) {
        nextPlanets[p.id] = { ...nextPlanets[p.id], capital: null };
      }
    }
    nextPlanets[planetId] = { ...nextPlanets[planetId], owner: capital, capital };
  } else {
    // `null` keeps an inherited capital (base map or era matchup) from coming back on this planet.
    nextPlanets[planetId] = { ...nextPlanets[planetId], capital: null };
  }

  return {
    ...draft,
    matchups: {
      ...draft.matchups,
      [matchupKey]: {
        ...curMatchup,
        planets: nextPlanets,
      },
    },
  };
}

// Cleans and serializes non-empty matchup overrides for `.galaxy.json` output.
function serializeMatchups(
  matchups: Record<string, EditorMatchupOverride>,
): Record<string, GalaxyMatchupOverride> | undefined {
  const out: Record<string, GalaxyMatchupOverride> = {};
  for (const [key, entry] of Object.entries(matchups)) {
    const planets: GalaxyMatchupOverride["planets"] = {};
    for (const [pId, po] of Object.entries(entry.planets)) {
      if (po.owner !== undefined || po.capital !== undefined) {
        planets[pId] = {
          ...(po.owner !== undefined ? { owner: po.owner } : {}),
          ...(po.capital !== undefined ? { capital: po.capital } : {}),
        };
      }
    }
    const hasFs = Boolean(entry.fleetStart?.a || entry.fleetStart?.b);
    if (Object.keys(planets).length > 0 || hasFs) {
      out[key] = {
        planets,
        ...(hasFs
          ? {
              fleetStart: {
                ...(entry.fleetStart?.a ? { a: entry.fleetStart.a } : {}),
                ...(entry.fleetStart?.b ? { b: entry.fleetStart.b } : {}),
              },
            }
          : {}),
      };
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

// Serializes the draft into a plain-English `.galaxy.json` object ready for validation and export.
export function serializeGalaxyObject(draft: EditorGalaxyDraft): Record<string, unknown> {
  const serializedMatchups = serializeMatchups(draft.matchups);
  const out: Record<string, unknown> = {
    schemaVersion: GALAXY_SCHEMA_VERSION,
    id: draft.id.trim(),
    name: draft.name.trim() || "Custom Galaxy",
    ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
    ...(Math.abs(draft.planetScale - GALAXY_PLANET_SCALE_DEFAULT) > 0.001
      ? { planetScale: round2(draft.planetScale) }
      : {}),
    ...(Math.abs(draft.cameraZoom - GALAXY_CAMERA_ZOOM_DEFAULT) > 0.1
      ? { cameraZoom: Math.round(draft.cameraZoom) }
      : {}),
    planets: draft.planets.map((p) => ({
      id: p.id,
      name: p.name.trim() || p.id,
      ...(p.capturable ? {} : { capturable: false }),
      ...(p.capturable && p.owner !== null ? { owner: p.owner } : {}),
      ...(p.capturable && p.capital ? { capital: p.capital } : {}),
      ...(p.capturable && p.hero?.trim() ? { hero: p.hero.trim() } : {}),
      ...(p.capturable && p.battle ? { battle: toJsonBattle(p.battle, p.eraFallbacks) } : {}),
      ...(p.capturable && p.fallbackBattle ? { fallbackBattle: p.fallbackBattle } : {}),
      layout: {
        x: round2(p.x),
        z: round2(p.z),
        radius: round2(p.radius),
        ...(p.capturable && p.look ? { look: p.look } : {}),
        ...(p.capturable ? { blurb: p.blurb.trim() || `${p.name} sector.` } : p.blurb.trim() ? { blurb: p.blurb.trim() } : {}),
        ...(p.seed !== undefined ? { seed: round2(p.seed) } : {}),
        ...(p.relief !== undefined ? { relief: round2(p.relief) } : {}),
        ...(p.erosionColor !== undefined ? { erosionColor: round2(p.erosionColor) } : {}),
        ...(p.clouds !== undefined ? { clouds: round2(p.clouds) } : {}),
        ...(p.lights !== undefined ? { lights: round2(p.lights) } : {}),
        ...(p.tilt !== undefined ? { tilt: round2(p.tilt) } : {}),
      },
      ...(p.capturable && p.bonuses.length > 0 ? { bonuses: p.bonuses } : {}),
      winMultiplier: p.capturable ? round2(p.winMultiplier) : 0,
      lossMultiplier: p.capturable ? round2(p.lossMultiplier) : 0,
    })),
    lanes: draft.lanes,
    fleetStart: draft.fleetStart,
    ...(serializedMatchups ? { matchups: serializedMatchups } : {}),
    spaceBattle: toJsonBattle(draft.spaceBattle, undefined),
    ...(draft.fallbackBattle ? { fallbackBattle: draft.fallbackBattle } : {}),
  };
  return out;
}

// Validates the editor draft using the authoritative server galaxy schema and returns checklist booleans.
export function validateGalaxyDraft(draft: EditorGalaxyDraft): DraftValidation {
  const hasSideA = draft.planets.some((p) => p.capturable && p.owner === "a");
  const hasSideB = draft.planets.some((p) => p.capturable && p.owner === "b");
  const capA = draft.planets.filter((p) => p.capital === "a");
  const capB = draft.planets.filter((p) => p.capital === "b");
  const capitalsOk =
    (capA.length === 0 && capB.length === 0) ||
    (capA.length === 1 && capB.length === 1 && capA[0]?.owner === "a" && capB[0]?.owner === "b");
  const editorIssues: string[] = [];
  // A half-set pair is the in-between state of moving a capital: say how to finish it.
  if ((capA.length === 0) !== (capB.length === 0)) {
    const missing = capA.length === 0 ? "A" : "B";
    const kept = missing === "A" ? "B" : "A";
    editorIssues.push(
      `Faction ${missing} has no capital. Pick one for Faction ${missing}, or set Faction ${kept}'s capital to None.`,
    );
  }
  let allProbabilitiesValid = true;
  // CO-OP is singleplayer only, so every world needs a multiplayer-playable mode (or a playable galaxy fallback).
  let multiplayerModesOk = true;
  const galaxyFallbackPlayable =
    draft.fallbackBattle !== undefined &&
    !MapCatalog.instance.isSinglePlayerOnly(draft.fallbackBattle.gamemode);
  const allBattlesSet = draft.planets.every((p) => {
    if (!p.capturable) return true;
    const pair = primaryBattlePair(p.battle);
    if (!pair || !MapCatalog.instance.resolve(pair.map, pair.gamemode)) return false;
    const opts = battleOptionsList(p.battle);
    const probCheck = validateBattleProbabilities(opts);
    if (!probCheck.valid && probCheck.error) {
      allProbabilitiesValid = false;
      editorIssues.push(`${p.name}: ${probCheck.error}`);
    }
    const hasMultiplayerMode =
      galaxyFallbackPlayable || opts.some((o) => !MapCatalog.instance.isSinglePlayerOnly(o.gamemode));
    if (!hasMultiplayerMode) {
      multiplayerModesOk = false;
      editorIssues.push(
        `${p.name}: only single player (CO-OP) modes; multiplayer campaigns need at least one other mode`,
      );
    }
    return true;
  });

  let bonusesValid = true;
  for (const p of draft.planets) {
    if (!p.capturable) continue;
    for (let i = 0; i < p.bonuses.length; i += 1) {
      const b = p.bonuses[i]!;
      const conflict = findBonusConflict(p.bonuses.slice(0, i), b);
      if (conflict) {
        bonusesValid = false;
        editorIssues.push(`${p.name}: ${conflict}`);
        break;
      }
    }
  }

  let isolatedCount = 0;
  let connected = draft.planets.length <= 1;
  if (draft.planets.length > 1) {
    const adj = new Map<string, Set<string>>();
    for (const p of draft.planets) adj.set(p.id, new Set());
    for (const [u, v] of draft.lanes) {
      adj.get(u)?.add(v);
      adj.get(v)?.add(u);
    }
    const visited = new Set<string>();
    const queue = [draft.planets[0]!.id];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (visited.has(cur)) continue;
      visited.add(cur);
      for (const nxt of adj.get(cur) ?? []) {
        if (!visited.has(nxt)) queue.push(nxt);
      }
    }
    isolatedCount = draft.planets.length - visited.size;
    connected = isolatedCount === 0;
  }

  let minSeparationOk = true;
  for (let i = 0; i < draft.planets.length; i += 1) {
    for (let j = i + 1; j < draft.planets.length; j += 1) {
      const a = draft.planets[i]!;
      const b = draft.planets[j]!;
      if (Math.hypot(a.x - b.x, a.z - b.z) < PLANET_LAYOUT_MIN_SEPARATION) {
        minSeparationOk = false;
      }
    }
  }

  const parsed = GalaxySchemaFactory.safeParseFile(serializeGalaxyObject(draft));
  const schemaIssues = parsed.success
    ? []
    : parsed.error.issues.map((issue) =>
        issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
      );
  const issues = [...editorIssues, ...schemaIssues];

  return {
    valid: parsed.success && allProbabilitiesValid && bonusesValid && multiplayerModesOk,
    issues,
    hasSideA,
    hasSideB,
    connected,
    isolatedCount,
    capitalsOk: capitalsOk && !schemaIssues.some((issue) => /capital/i.test(issue)),
    allBattlesSet: allBattlesSet && allProbabilitiesValid,
    minSeparationOk,
  };
}

// Collects universal upgrade tracks and faction-specific catalog items (disambiguating shared item ids).
export function listBonusItemOptions(): BonusItemOption[] {
  const rawItems: { id: string; name: string; group: string; factionId: string; factionName: string }[] = [];
  const idCounts = new Map<string, number>();
  for (const faction of ShippedCatalog.instance.listFactions()) {
    for (const item of ShippedCatalog.instance.factionItems(faction.id)) {
      rawItems.push({
        id: item.id,
        name: item.name,
        group: item.category,
        factionId: faction.id,
        factionName: faction.name,
      });
      idCounts.set(item.id, (idCounts.get(item.id) ?? 0) + 1);
    }
  }
  const out: BonusItemOption[] = [
    ...shopRules.tiered.map((track) => ({
      key: `all:${track.id}`,
      id: track.id,
      label: track.name,
      name: track.name,
      group: "upgrades",
      factionId: null,
    })),
    ...rawItems.map((entry) => ({
      key: `${entry.factionId}:${entry.id}`,
      id: entry.id,
      label: (idCounts.get(entry.id) ?? 0) > 1 ? `${entry.name} (${entry.factionName})` : entry.name,
      name: entry.name,
      group: entry.group,
      factionId: entry.factionId,
    })),
  ];
  return out.sort((a, b) => a.label.localeCompare(b.label));
}

// Converts an editor draft into a `GalaxyViewState` for live 3D shader, matchup color, capital, & zoom preview (with no fleets rendered).
export function draftToGalaxyViewState(
  draft: EditorGalaxyDraft,
  matchupKey = "any",
): GalaxyViewState {
  const resolved = resolveMatchupKeyDescriptor(matchupKey);
  const factionA = resolved.factions?.a ?? { id: "rebel-alliance", name: "Faction A" };
  const factionB = resolved.factions?.b ?? { id: "galactic-empire", name: "Faction B" };

  const control = getEffectiveControlMap(draft, matchupKey);
  const planets: GalaxyPlanetView[] = draft.planets.map((p) => {
    const eff = control.get(p.id)!;
    return {
      id: p.id,
      name: p.name,
      owner: p.capturable ? eff.owner : null,
      capturable: p.capturable,
      look: p.look,
      x: p.x * MAP_SPREAD,
      z: p.z * MAP_SPREAD,
      y: 0,
      radius: p.radius * draft.planetScale,
      battleReward: Math.round(1000 * p.winMultiplier),
      bonuses: p.bonuses.map((b): PlanetBonusView => {
        const scope = b.factions?.length ? { factions: [...b.factions] } : {};
        if (b.type === "battle-income") {
          return { type: "battle-income", percent: b.percent, credits: Math.round(10 * b.percent * p.winMultiplier), ...scope };
        }
        if (b.type === "shipyard") return { type: "shipyard", percent: b.percent, ...scope };
        if (b.type === "trade-hub") return { type: "trade-hub", credits: Math.round(1000 * b.units), ...scope };
        if (b.type === "recruitment-center") {
          return { type: "recruitment-center", itemId: b.itemId, itemName: b.itemId, amount: b.percent ?? b.amount ?? 1, inPercent: b.percent !== undefined, ...scope };
        }
        if (b.type === "shop-discount") return { type: "shop-discount", itemId: b.itemId, percent: b.percent, itemName: b.itemId, ...scope };
        if (b.type === "unlock") return { type: "unlock", itemId: b.itemId, itemName: b.itemId, free: b.free === true, ...scope };
        return { type: "grant", itemId: b.itemId, itemName: b.itemId, qty: b.packs ?? b.qty ?? 1, inPacks: b.packs !== undefined, ...scope };
      }),
      attackWinReward: Math.round(1000 * p.winMultiplier),
      attackLossReward: Math.round(1000 * p.lossMultiplier),
      conquerReward: p.capturable && !eff.owner ? 500 : 0,
      blurb: p.blurb,
      hero: p.hero,
      tuning:
        p.seed !== undefined ||
        p.relief !== undefined ||
        p.erosionColor !== undefined ||
        p.clouds !== undefined ||
        p.lights !== undefined ||
        p.tilt !== undefined
          ? {
              seed: p.seed,
              relief: p.relief,
              erosionColor: p.erosionColor,
              clouds: p.clouds,
              lights: p.lights,
              tilt: p.tilt,
            }
          : undefined,
      isCapital: p.capturable && eff.owner !== null && eff.capital === eff.owner,
      contested: false,
      inBattle: false,
      fleetsPresent: [],
    };
  });

  const ownership = {
    a: planets.filter((p) => p.owner === "a").length,
    b: planets.filter((p) => p.owner === "b").length,
  };

  return {
    motionUntil: 0,
    turn: 1,
    phase: "planning",
    resolutionFirstMover: "a",
    resolutionActiveSide: null,
    secondsLeft: 0,
    turnClock: { lengthSeconds: 0, deadlineMs: null, pausedRemainingMs: null },
    viewerSide: null,
    viewerPlayerId: null,
    voters: 0,
    treasury: { credits: 1000 },
    ownership,
    defaultZoom: draft.cameraZoom,
    planets,
    lanes: draft.lanes,
    fleets: [],
    commanders: [],
    winner: null,
    isCommander: false,
    myVote: null,
    factions: {
      a: { id: factionA.id, name: factionA.name, shipCost: 1500 },
      b: { id: factionB.id, name: factionB.name, shipCost: 1500 },
    },
    destructions: [],
    captures: [],
    ledgerChanges: [],
    battle: {
      kind: "idle",
      stage: null,
      planetId: null,
      planetName: null,
      label: null,
      viewerParticipates: false,
      outcome: null,
      winner: null,
      winnerName: null,
      eliminations: null,
      deaths: null,
      kyberError: null,
      historyCount: 0,
      lastResult: null,
      finalBattle: false,
    },
    commanderSuccession: null,
    waitingFor: [],
    lastInaction: null,
    comebacks: { a: null, b: null },
  };
}
