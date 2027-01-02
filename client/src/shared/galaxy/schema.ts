// Zod schemas for galaxy definitions, plain-English map/mode specs, fallbacks, and bonuses.
import { z } from "zod";
import { Bonuses, PlanetBonusSchema } from "./bonuses.js";
import { MapCatalog } from "./mapCatalog.js";
import { findMatchupOverride, resolveMatchupControl } from "./matchupControl.js";

export const GALAXY_SCHEMA_VERSION = 1 as const;

export const GalaxySideSchema = z.enum(["a", "b"]);

export type GalaxySide = z.infer<typeof GalaxySideSchema>;

/** Shader / sprite look keys consumed by the galaxy map client. */
export const PlanetLookSchema = z.enum([
  "desert",
  "ice",
  "forest",
  "ocean",
  "lava",
  "city",
  "gas",
  "rock",
  "jungle",
]);

export type PlanetLook = z.infer<typeof PlanetLookSchema>;

/**
 * Minimum center distance on the galactic x/z plane between any two planets.
 * Prevents overlapping worlds in the 3D map.
 */
export const PLANET_LAYOUT_MIN_SEPARATION = 0.5;

/** Per-planet visual layout for the 3D galaxy map (positions, size, look, blurb, and optional shader tuning). A waypoint has no look and may have an empty blurb. */
export const PlanetLayoutSchema = z.object({
  x: z.number().finite(),
  z: z.number().finite(),
  y: z.number().finite().optional(),
  radius: z.number().positive().finite(),
  look: PlanetLookSchema.optional(),
  blurb: z.string().default(""),
  seed: z.number().min(0).max(1).optional(),
  relief: z.number().min(0).max(0.6).optional(),
  erosionColor: z.number().min(0).max(1).optional(),
  clouds: z.number().min(0).max(1).optional(),
  lights: z.number().min(0).max(3).optional(),
  tilt: z.number().min(-1.6).max(1.6).optional(),
});

export type PlanetLayout = z.infer<typeof PlanetLayoutSchema>;

/** Canonical resolved concrete battle link. */
export const FixedBattleLinkSchema = z.object({
  kind: z.literal("fixed"),
  map: z.string().min(1),
  mode: z.string().min(1),
  mapName: z.string().min(1),
  modeName: z.string().min(1),
});

export type FixedBattleLink = z.infer<typeof FixedBattleLinkSchema>;

/** One option inside a weighted randomized battle selection. */
export const WeightedBattleOptionSchema = z.object({
  map: z.string().min(1),
  mode: z.string().min(1),
  mapName: z.string().min(1),
  modeName: z.string().min(1),
  weight: z.number().positive().finite(),
});

export type WeightedBattleOption = z.infer<typeof WeightedBattleOptionSchema>;

/** Normalized weighted battle link. */
export const WeightedBattleLinkSchema = z.object({
  kind: z.literal("weighted"),
  options: z.array(WeightedBattleOptionSchema).min(1),
});

/** Normalized battle spec attached to planets, spaceBattle, and fallbacks. */
export const NormalizedBattleLinkSchema = z.discriminatedUnion("kind", [
  FixedBattleLinkSchema,
  WeightedBattleLinkSchema,
]);

export type NormalizedBattleLink = z.infer<typeof NormalizedBattleLinkSchema>;

/** Plain-English input for one concrete map + gamemode pair. */
const ConcreteInputSchema = z
  .object({
    map: z.string().min(1),
    gamemode: z.string().min(1),
  })
  .strict();

/** Parses plain-English `{ map, gamemode }` or an already-normalized FixedBattleLink idempotently. */
export const FixedBattleInputSchema: z.ZodType<FixedBattleLink> = z.preprocess(
  (input) => input,
  z.union([
    FixedBattleLinkSchema.superRefine((val, ctx) => {
      if (!MapCatalog.instance.byIds(val.map, val.mode)) {
        ctx.addIssue({
          code: "custom",
          message: `Unknown Kyber map/mode ids ("${val.map}", "${val.mode}")`,
        });
      }
    }),
    ConcreteInputSchema.transform((val, ctx): FixedBattleLink => {
      const resolved = MapCatalog.instance.resolve(val.map, val.gamemode);
      if (!resolved) {
        const knownMode = MapCatalog.instance.findModeName(val.gamemode);
        const hint = knownMode
          ? `Map "${val.map}" is not valid for "${knownMode}"`
          : `Unknown gamemode "${val.gamemode}"`;
        ctx.addIssue({
          code: "custom",
          message: hint,
        });
        return z.NEVER;
      }
      return {
        kind: "fixed",
        map: resolved.map,
        mode: resolved.mode,
        mapName: resolved.mapName,
        modeName: resolved.modeName,
      };
    }),
  ]),
);

const WeightedOptionInputSchema = z
  .object({
    map: z.string().min(1),
    gamemode: z.string().min(1),
    weight: z.number().positive().finite().optional(),
    probability: z.number().positive().finite().optional(),
  })
  .strict()
  .transform((val, ctx): WeightedBattleOption => {
    const resolvedWeight = val.weight ?? val.probability;
    if (resolvedWeight === undefined) {
      ctx.addIssue({
        code: "custom",
        message: "Weighted battle option requires a positive weight or probability",
      });
      return z.NEVER;
    }
    const resolved = MapCatalog.instance.resolve(val.map, val.gamemode);
    if (!resolved) {
      const knownMode = MapCatalog.instance.findModeName(val.gamemode);
      ctx.addIssue({
        code: "custom",
        message: knownMode
          ? `Map "${val.map}" is not valid for "${knownMode}"`
          : `Unknown gamemode "${val.gamemode}"`,
      });
      return z.NEVER;
    }
    return {
      map: resolved.map,
      mode: resolved.mode,
      mapName: resolved.mapName,
      modeName: resolved.modeName,
      weight: resolvedWeight,
    };
  });

const WeightedInputSchema = z
  .object({
    options: z.array(WeightedOptionInputSchema).min(1),
  })
  .strict()
  .superRefine((val, ctx) => {
    const seen = new Set<string>();
    for (const [index, entry] of val.options.entries()) {
      const key = `${entry.map}\0${entry.mode}`;
      if (seen.has(key)) {
        ctx.addIssue({
          code: "custom",
          message: `Duplicate battle option (${entry.mapName}, ${entry.modeName})`,
          path: ["options", index],
        });
      }
      seen.add(key);
    }
  })
  .transform((val): NormalizedBattleLink => ({
    kind: "weighted",
    options: val.options,
  }));

/** Parses concrete `{ map, gamemode }`, `{ options }`, or normalized link idempotently. */
export const BattleLinkSchema: z.ZodType<NormalizedBattleLink> = z.union([
  NormalizedBattleLinkSchema.superRefine((val, ctx) => {
    const entries = val.kind === "fixed" ? [val] : val.options;
    for (const entry of entries) {
      if (!MapCatalog.instance.byIds(entry.map, entry.mode)) {
        ctx.addIssue({
          code: "custom",
          message: `Unknown Kyber map/mode ids ("${entry.map}", "${entry.mode}")`,
        });
      }
    }
  }),
  WeightedInputSchema,
  FixedBattleInputSchema,
]);

/** Defaults multipliers: 1 on capturable sites, 0 on waypoints that omit them. */
function defaultPlanetMultipliers(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const row = { ...(input as Record<string, unknown>) };
  const capturable = row.capturable !== false;
  if (row.winMultiplier === undefined) row.winMultiplier = capturable ? 1 : 0;
  if (row.lossMultiplier === undefined) row.lossMultiplier = capturable ? 1 : 0;
  return row;
}

/** Matchup override selector key (`<factionA>@<factionB>`). */
export const MatchupPairKeySchema = z.string().regex(
  /^[^@/]+@[^@/]+$/,
  "Matchup override keys must follow <factionA>@<factionB>",
);

/** Matchup-specific planet ownership or capital override. A `null` capital means "not a capital in this matchup". */
export const GalaxyMatchupPlanetOverrideSchema = z.object({
  owner: GalaxySideSchema.nullable().optional(),
  capital: GalaxySideSchema.nullable().optional(),
});

export type GalaxyMatchupPlanetOverride = z.infer<
  typeof GalaxyMatchupPlanetOverrideSchema
>;

/** Matchup-specific planet ownership, capital, and fleet start overrides. */
export const GalaxyMatchupOverrideSchema = z.object({
  planets: z.record(z.string().min(1), GalaxyMatchupPlanetOverrideSchema).default({}),
  fleetStart: z
    .object({
      a: z.string().min(1).optional(),
      b: z.string().min(1).optional(),
    })
    .optional(),
});

export type GalaxyMatchupOverride = z.infer<typeof GalaxyMatchupOverrideSchema>;

/** The eras that have their own worlds; a cross-era matchup has none. */
export const EraSchema = z.enum(["ot", "prequel", "sequel"]);
export type Era = z.infer<typeof EraSchema>;

/** The match a planet plays in `era` instead of `match` when cross-era battles are off and `match` is not from that era. */
export const EraFallbackSchema = z.object({
  era: EraSchema,
  match: FixedBattleInputSchema,
  battle: FixedBattleInputSchema,
});
export type EraFallback = z.infer<typeof EraFallbackSchema>;

/** Moves each battle option's `eraFallbacks` block onto the planet, as the server's parser does. */
function liftEraFallbacks(input: unknown): unknown {
  if (!input || typeof input !== "object" || Array.isArray(input)) return input;
  const row = input as Record<string, unknown>;
  const battle = row.battle as Record<string, unknown> | undefined;
  if (!battle || typeof battle !== "object") return input;
  const lifted: unknown[] = [];
  const strip = (option: unknown) => {
    if (!option || typeof option !== "object" || !("eraFallbacks" in option)) return option;
    const { eraFallbacks, ...rest } = option as Record<string, unknown>;
    for (const [era, fallback] of Object.entries((eraFallbacks ?? {}) as Record<string, unknown>)) {
      lifted.push({ era, match: { map: rest.map, gamemode: rest.gamemode }, battle: fallback });
    }
    return rest;
  };
  const stripped = Array.isArray(battle.options) ? { ...battle, options: battle.options.map(strip) } : strip(battle);
  return lifted.length > 0 ? { ...row, battle: stripped, eraFallbacks: lifted } : input;
}

/** Shared planet fields. Battle is optional so waypoints can omit it. */
function planetRowShape<T extends z.ZodType, F extends z.ZodType>(battle: T, fallback: F) {
  return {
    id: z.string().min(1),
    name: z.string().min(1),
    capturable: z.boolean().default(true),
    owner: GalaxySideSchema.nullable().default(null),
    winMultiplier: z.number().nonnegative().default(1),
    lossMultiplier: z.number().nonnegative().default(1),
    bonuses: z.array(PlanetBonusSchema).default([]),
    capital: GalaxySideSchema.optional(),
    hero: z.string().min(1).optional(),
    layout: PlanetLayoutSchema,
    battle: battle.optional(),
    fallbackBattle: fallback.optional(),
    eraFallbacks: z.array(EraFallbackSchema).optional(),
  };
}

/** Planet row with Zod plain-English map/mode resolution. */
export const GalaxyPlanetStructuralSchema = z.preprocess(
  (input) => liftEraFallbacks(defaultPlanetMultipliers(input)),
  z.object(planetRowShape(BattleLinkSchema, FixedBattleInputSchema)),
);

export const GALAXY_PLANET_SCALE_DEFAULT = 1;
export const GALAXY_CAMERA_ZOOM_DEFAULT = 62;

/** Galaxy JSON shape with Zod plain-English map/mode resolution. */
export const GalaxyDefinitionSchema = z.object({
  schemaVersion: z.literal(GALAXY_SCHEMA_VERSION),
  id: z
    .string()
    .min(1)
    .regex(
      /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
      "Galaxy id must be a kebab-case slug",
    ),
  name: z.string().min(1),
  description: z.string().min(1).optional(),
  planetScale: z.number().min(0.2).max(5).optional(),
  cameraZoom: z.number().min(10).max(160).optional(),
  planets: z.array(GalaxyPlanetStructuralSchema).min(1),
  lanes: z.array(z.tuple([z.string().min(1), z.string().min(1)])),
  fleetStart: z.object({
    a: z.string().min(1),
    b: z.string().min(1),
  }),
  matchups: z.record(MatchupPairKeySchema, GalaxyMatchupOverrideSchema).optional(),
  spaceBattle: BattleLinkSchema,
  fallbackBattle: FixedBattleInputSchema.optional(),
});

export type GalaxyDefinitionStructural = z.infer<
  typeof GalaxyDefinitionSchema
>;

/** Normalized galaxy definition (maps/modes resolved, cross-field validated). */
export const NormalizedGalaxySchema = GalaxyDefinitionSchema;

export type NormalizedGalaxyDefinition = z.infer<
  typeof NormalizedGalaxySchema
>;

/** Candidate concrete entries on a normalized battle link. */
export function battleLinkOptions(
  link: NormalizedBattleLink,
): readonly FixedBattleLink[] {
  if (link.kind === "fixed") {
    return [link];
  }
  return link.options.map((option) => ({
    kind: "fixed",
    map: option.map,
    mode: option.mode,
    mapName: option.mapName,
    modeName: option.modeName,
  }));
}

/** Waypoint and capturable-neutral constraints on one galaxy's planet rows. */
function refinePlanetCaptureRules(
  planets: GalaxyDefinitionStructural["planets"],
  ctx: z.RefinementCtx,
): void {
  for (const [index, planet] of planets.entries()) {
    if (!planet.capturable) {
      if (planet.owner != null) {
        ctx.addIssue({
          code: "custom",
          message: `Non-capturable site "${planet.id}" cannot have an owner`,
          path: ["planets", index, "owner"],
        });
      }
      if ((planet.bonuses?.length ?? 0) > 0) {
        ctx.addIssue({
          code: "custom",
          message: `Non-capturable site "${planet.id}" cannot have bonuses`,
          path: ["planets", index, "bonuses"],
        });
      }
      if (planet.winMultiplier !== 0) {
        ctx.addIssue({
          code: "custom",
          message: `Non-capturable site "${planet.id}" cannot have a win multiplier`,
          path: ["planets", index, "winMultiplier"],
        });
      }
      if (planet.lossMultiplier !== 0) {
        ctx.addIssue({
          code: "custom",
          message: `Non-capturable site "${planet.id}" cannot have a loss multiplier`,
          path: ["planets", index, "lossMultiplier"],
        });
      }
      if (planet.battle != null) {
        ctx.addIssue({
          code: "custom",
          message: `Non-capturable site "${planet.id}" cannot have a battle`,
          path: ["planets", index, "battle"],
        });
      }
      if (planet.fallbackBattle != null) {
        ctx.addIssue({
          code: "custom",
          message: `Non-capturable site "${planet.id}" cannot have a fallbackBattle`,
          path: ["planets", index, "fallbackBattle"],
        });
      }
      if (planet.capital !== undefined) {
        ctx.addIssue({
          code: "custom",
          message: `Non-capturable site "${planet.id}" cannot be a capital`,
          path: ["planets", index, "capital"],
        });
      }
      continue;
    }
    if (planet.battle == null) {
      ctx.addIssue({
        code: "custom",
        message: `Capturable site "${planet.id}" requires a battle link`,
        path: ["planets", index, "battle"],
      });
    }
  }
}

/** Cross-field galaxy rules shared by structural and catalog-aware parsers. */
function refineGalaxyCrossFields(
  data: GalaxyDefinitionStructural,
  ctx: z.RefinementCtx,
  fileStem?: string,
): void {
  if (fileStem !== undefined && data.id !== fileStem) {
    ctx.addIssue({
      code: "custom",
      message: `Galaxy id "${data.id}" must match file stem "${fileStem}"`,
      path: ["id"],
    });
  }

  const planetIds = new Set<string>();
  for (const [index, planet] of data.planets.entries()) {
    if (planetIds.has(planet.id)) {
      ctx.addIssue({
        code: "custom",
        message: `Duplicate planet id "${planet.id}"`,
        path: ["planets", index, "id"],
      });
    }
    planetIds.add(planet.id);
    if (planet.capturable && !planet.layout.look) {
      ctx.addIssue({ code: "custom", message: "Planet look is required on a capturable world", path: ["planets", index, "layout", "look"] });
    }
    if (planet.capturable && !planet.layout.blurb) {
      ctx.addIssue({ code: "custom", message: "Planet blurb must not be empty", path: ["planets", index, "layout", "blurb"] });
    }
  }

  const edgeKeys = new Set<string>();
  for (const [index, [a, b]] of data.lanes.entries()) {
    if (a === b) {
      ctx.addIssue({
        code: "custom",
        message: "Lane cannot connect a planet to itself",
        path: ["lanes", index],
      });
      continue;
    }
    if (!planetIds.has(a)) {
      ctx.addIssue({
        code: "custom",
        message: `Unknown planet "${a}" in lane`,
        path: ["lanes", index, 0],
      });
    }
    if (!planetIds.has(b)) {
      ctx.addIssue({
        code: "custom",
        message: `Unknown planet "${b}" in lane`,
        path: ["lanes", index, 1],
      });
    }
    const key = a < b ? `${a}\0${b}` : `${b}\0${a}`;
    if (edgeKeys.has(key)) {
      ctx.addIssue({
        code: "custom",
        message: `Duplicate lane between "${a}" and "${b}"`,
        path: ["lanes", index],
      });
    }
    edgeKeys.add(key);
  }

  if (data.planets.length > 0 && data.lanes.length >= 0) {
    const adj = new Map<string, Set<string>>();
    for (const id of planetIds) {
      adj.set(id, new Set());
    }
    for (const [a, b] of data.lanes) {
      adj.get(a)?.add(b);
      adj.get(b)?.add(a);
    }
    const start = data.planets[0]?.id;
    if (start !== undefined) {
      const visited = new Set<string>();
      const queue = [start];
      while (queue.length > 0) {
        const current = queue.shift();
        if (current === undefined || visited.has(current)) {
          continue;
        }
        visited.add(current);
        for (const next of adj.get(current) ?? []) {
          if (!visited.has(next)) {
            queue.push(next);
          }
        }
      }
      if (visited.size !== planetIds.size) {
        ctx.addIssue({
          code: "custom",
          message: "Lane graph must connect every planet",
          path: ["lanes"],
        });
      }
    }
  }

  refinePlanetCaptureRules(data.planets, ctx);

  const aPlanets = data.planets.filter((p) => p.owner === "a");
  const bPlanets = data.planets.filter((p) => p.owner === "b");
  if (aPlanets.length === 0) {
    ctx.addIssue({
      code: "custom",
      message: "Side a must own at least one planet",
      path: ["planets"],
    });
  }
  if (bPlanets.length === 0) {
    ctx.addIssue({
      code: "custom",
      message: "Side b must own at least one planet",
      path: ["planets"],
    });
  }

  const aCapitals = data.planets.filter((p) => p.capital === "a");
  const bCapitals = data.planets.filter((p) => p.capital === "b");
  const anyCapital = aCapitals.length + bCapitals.length > 0;
  if (anyCapital) {
    if (aCapitals.length !== 1) {
      ctx.addIssue({
        code: "custom",
        message: "Exactly one side a capital planet is required when capitals are used",
        path: ["planets"],
      });
    }
    if (bCapitals.length !== 1) {
      ctx.addIssue({
        code: "custom",
        message: "Exactly one side b capital planet is required when capitals are used",
        path: ["planets"],
      });
    }
    const aCapital = aCapitals[0];
    if (aCapital !== undefined && aCapital.owner !== "a") {
      ctx.addIssue({
        code: "custom",
        message: `Side a capital "${aCapital.id}" must be owned by a`,
        path: ["planets"],
      });
    }
    const bCapital = bCapitals[0];
    if (bCapital !== undefined && bCapital.owner !== "b") {
      ctx.addIssue({
        code: "custom",
        message: `Side b capital "${bCapital.id}" must be owned by b`,
        path: ["planets"],
      });
    }
  }

  if (!planetIds.has(data.fleetStart.a)) {
    ctx.addIssue({
      code: "custom",
      message: `fleetStart.a references unknown planet "${data.fleetStart.a}"`,
      path: ["fleetStart", "a"],
    });
  }
  if (!planetIds.has(data.fleetStart.b)) {
    ctx.addIssue({
      code: "custom",
      message: `fleetStart.b references unknown planet "${data.fleetStart.b}"`,
      path: ["fleetStart", "b"],
    });
  }

  if (data.matchups) {
    for (const [key, override] of Object.entries(data.matchups)) {
      const [facA, facB] = key.split("@");
      if (!facA || !facB || facA === facB) {
        ctx.addIssue({
          code: "custom",
          message: `Matchup key "${key}" must specify two distinct factions`,
          path: ["matchups", key],
        });
      }
      for (const pId of Object.keys(override.planets)) {
        if (!planetIds.has(pId)) {
          ctx.addIssue({
            code: "custom",
            message: `Matchup "${key}" references unknown planet "${pId}"`,
            path: ["matchups", key, "planets", pId],
          });
        }
      }
      if (override.fleetStart?.a && !planetIds.has(override.fleetStart.a)) {
        ctx.addIssue({
          code: "custom",
          message: `Matchup "${key}" fleetStart.a references unknown planet "${override.fleetStart.a}"`,
          path: ["matchups", key, "fleetStart", "a"],
        });
      }
      if (override.fleetStart?.b && !planetIds.has(override.fleetStart.b)) {
        ctx.addIssue({
          code: "custom",
          message: `Matchup "${key}" fleetStart.b references unknown planet "${override.fleetStart.b}"`,
          path: ["matchups", key, "fleetStart", "b"],
        });
      }
      const { rows: control, inherited } = resolveMatchupControl(data.planets, data.matchups, {
        a: facA ?? "",
        b: facB ?? "",
      });
      const effPlanets = data.planets.map((p) => ({ ...p, ...control.get(p.id)! }));
      if (!effPlanets.some((p) => p.owner === "a")) {
        ctx.addIssue({
          code: "custom",
          message: `Matchup "${key}" must leave Faction A owning at least one planet`,
          path: ["matchups", key, "planets"],
        });
      }
      if (!effPlanets.some((p) => p.owner === "b")) {
        ctx.addIssue({
          code: "custom",
          message: `Matchup "${key}" must leave Faction B owning at least one planet`,
          path: ["matchups", key, "planets"],
        });
      }
      const mCapA = effPlanets.filter((p) => p.capital === "a");
      const mCapB = effPlanets.filter((p) => p.capital === "b");
      // A capital that only came from an era matchup is not this matchup's to complete: the other side may have none.
      const onlyInherited =
        (mCapA.length === 0 || inherited.has("a")) && (mCapB.length === 0 || inherited.has("b"));
      if (mCapA.length + mCapB.length > 0 && !onlyInherited) {
        if (mCapA.length !== 1 || mCapA[0]?.owner !== "a") {
          ctx.addIssue({
            code: "custom",
            message: `Matchup "${key}" requires exactly one Faction A capital owned by a`,
            path: ["matchups", key, "planets"],
          });
        }
        if (mCapB.length !== 1 || mCapB[0]?.owner !== "b") {
          ctx.addIssue({
            code: "custom",
            message: `Matchup "${key}" requires exactly one Faction B capital owned by b`,
            path: ["matchups", key, "planets"],
          });
        }
      }
    }
  }

  for (let i = 0; i < data.planets.length; i++) {
    const a = data.planets[i]!;
    for (let j = i + 1; j < data.planets.length; j++) {
      const b = data.planets[j]!;
      const dx = a.layout.x - b.layout.x;
      const dz = a.layout.z - b.layout.z;
      const dist = Math.hypot(dx, dz);
      if (dist < PLANET_LAYOUT_MIN_SEPARATION) {
        ctx.addIssue({
          code: "custom",
          message: `Planets "${a.id}" and "${b.id}" are too close (${dist.toFixed(3)} < ${PLANET_LAYOUT_MIN_SEPARATION})`,
          path: ["planets", j, "layout"],
        });
      }
    }
  }
}

/** Error when a galaxy file still uses battleReward/lossReward. */
function legacyRewardError(raw: unknown): string | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const planets = (raw as { planets?: unknown }).planets;
  if (!Array.isArray(planets)) return undefined;
  for (const planet of planets) {
    if (
      planet &&
      typeof planet === "object" &&
      ("battleReward" in planet || "lossReward" in planet)
    ) {
      return "Galaxy files use winMultiplier and lossMultiplier; battleReward/lossReward were removed";
    }
  }
  return undefined;
}

/** Failed parse used when a galaxy file still has battleReward/lossReward. */
function failLegacyRewards(): z.ZodSafeParseResult<NormalizedGalaxyDefinition> {
  return z
    .object({})
    .superRefine((_, ctx) => {
      ctx.addIssue({
        code: "custom",
        message:
          "Galaxy files use winMultiplier and lossMultiplier; battleReward/lossReward were removed",
        path: ["planets", "winMultiplier"],
      });
    })
    .safeParse({}) as unknown as z.ZodSafeParseResult<NormalizedGalaxyDefinition>;
}

/** Splits a legacy (catalog, raw, stem) call from (raw, stem). */
function galaxyFileArgs(
  first: unknown,
  second?: unknown,
  third?: string,
): { raw: unknown; fileStem?: string } {
  const legacyCatalog =
    typeof first === "object" && first != null && "mapIds" in first;
  if (legacyCatalog) {
    return { raw: second, fileStem: third };
  }
  return { raw: first, fileStem: typeof second === "string" ? second : undefined };
}

/** Parses galaxy files. Map and mode strings are real Kyber ids and are not checked. */
export class GalaxySchemaFactory {
  /** Returns a parser for a galaxy file. */
  static build(): z.ZodType<NormalizedGalaxyDefinition> {
    return GalaxySchemaFactory.schema();
  }

  /** Parses a galaxy file. An optional leading catalog argument is ignored. */
  static parseFile(
    first: unknown,
    second?: unknown,
    fileStem?: string,
  ): NormalizedGalaxyDefinition {
    const args = galaxyFileArgs(first, second, fileStem);
    const legacy = legacyRewardError(args.raw);
    if (legacy) {
      const failed = failLegacyRewards();
      if (!failed.success) throw failed.error;
    }
    return GalaxySchemaFactory.schema(args.fileStem).parse(args.raw);
  }

  /** Safe-parse wrapper returning zod issues. */
  static safeParseFile(
    first: unknown,
    second?: unknown,
    fileStem?: string,
  ): z.ZodSafeParseResult<NormalizedGalaxyDefinition> {
    const args = galaxyFileArgs(first, second, fileStem);
    if (legacyRewardError(args.raw)) return failLegacyRewards();
    return GalaxySchemaFactory.schema(args.fileStem).safeParse(args.raw);
  }

  /** Structural galaxy schema plus cross-field checks. */
  private static schema(fileStem?: string): z.ZodType<NormalizedGalaxyDefinition> {
    return GalaxyDefinitionSchema.superRefine((data, ctx) => {
      refineGalaxyCrossFields(data, ctx, fileStem);
    }) as z.ZodType<NormalizedGalaxyDefinition>;
  }
}

/** Returns a copy of `galaxy` with any matchup-specific planet owners/capitals/fleetStarts baked in and out-of-matchup bonuses stripped. */
export function resolveGalaxyForMatchup(
  galaxy: NormalizedGalaxyDefinition,
  factions?: { a: string; b: string },
): NormalizedGalaxyDefinition {
  const cloned = structuredClone(galaxy);
  if (factions) {
    cloned.planets = cloned.planets.map((planet) => ({
      ...planet,
      bonuses: Bonuses.instance.forMatch(planet.bonuses, factions),
    }));
  }
  if (!factions || !cloned.matchups) return cloned;
  const found = findMatchupOverride(cloned.matchups, factions.a, factions.b);
  const { rows } = resolveMatchupControl(cloned.planets, cloned.matchups, factions);
  cloned.planets = cloned.planets.map((planet) => ({ ...planet, ...rows.get(planet.id)! }));
  if (!found) return cloned;
  const { override, mirror: swap } = found;

  if (override.fleetStart) {
    const rawA = swap ? override.fleetStart.b : override.fleetStart.a;
    const rawB = swap ? override.fleetStart.a : override.fleetStart.b;
    const fallbackA = swap ? cloned.fleetStart.b : cloned.fleetStart.a;
    const fallbackB = swap ? cloned.fleetStart.a : cloned.fleetStart.b;
    cloned.fleetStart = {
      a: rawA ?? fallbackA,
      b: rawB ?? fallbackB,
    };
  } else if (swap) {
    cloned.fleetStart = {
      a: cloned.fleetStart.b,
      b: cloned.fleetStart.a,
    };
  }
  return cloned;
}

/** True when the map defines a capital world for both side slots (optionally for a specific faction matchup). */
export function galaxySupportsCapitals(
  galaxy: NormalizedGalaxyDefinition,
  factions?: { a: string; b: string },
): boolean {
  const effective = factions ? resolveGalaxyForMatchup(galaxy, factions) : galaxy;
  const hasA = effective.planets.some((p) => p.capital === "a");
  const hasB = effective.planets.some((p) => p.capital === "b");
  return hasA && hasB;
}
