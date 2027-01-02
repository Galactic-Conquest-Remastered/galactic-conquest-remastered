// The campaign galaxy as the server sends it: planets, layout, bonuses, lanes, and battle links (mirrors gc-content galaxy).
import { z } from "zod";
import { PlanetIdSchema, SideSchema, SlugSchema, perSide } from "./primitives.js";

/** The shader and sprite family a planet is drawn with. */
export const LookSchema = z.enum(["desert", "ice", "forest", "ocean", "lava", "city", "gas", "rock", "jungle"]);
export type Look = z.infer<typeof LookSchema>;

/** Where and how a planet is drawn on the 3D map. */
export const LayoutSchema = z.object({
  x: z.number(),
  z: z.number(),
  y: z.number().optional(),
  radius: z.number(),
  look: LookSchema.optional(),
  blurb: z.string(),
  seed: z.number().optional(),
  relief: z.number().optional(),
  erosionColor: z.number().optional(),
  clouds: z.number().optional(),
  lights: z.number().optional(),
  tilt: z.number().optional(),
});

/** A concrete Kyber map and mode with display names. */
export const MapModeSchema = z.object({
  map: z.string(),
  mode: z.string(),
  mapName: z.string(),
  modeName: z.string(),
});

/** A fixed battle or a weighted roll. */
export const BattleLinkSchema = z.discriminatedUnion("kind", [
  MapModeSchema.extend({ kind: z.literal("fixed") }),
  z.object({ kind: z.literal("weighted"), options: z.array(MapModeSchema.extend({ weight: z.number() })) }),
]);
export type BattleLink = z.infer<typeof BattleLinkSchema>;

const ScopeSchema = { factions: z.array(SlugSchema).optional() };

/** A bonus row as the galaxy file defines it. */
export const BonusSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("battle-income"), percent: z.number().int(), ...ScopeSchema }),
  z.object({ type: z.literal("shipyard"), percent: z.number().int(), ...ScopeSchema }),
  z.object({ type: z.literal("trade-hub"), units: z.number(), ...ScopeSchema }),
  z.object({ type: z.literal("recruitment-center"), itemId: SlugSchema, percent: z.number().int().optional(), amount: z.number().int().optional(), ...ScopeSchema }),
  z.object({ type: z.literal("shop-discount"), itemId: SlugSchema, percent: z.number().int(), ...ScopeSchema }),
  z.object({ type: z.literal("unlock"), itemId: SlugSchema, free: z.boolean().optional(), ...ScopeSchema }),
  z.object({ type: z.literal("grant"), itemId: SlugSchema, packs: z.number().int().optional(), qty: z.number().int().optional(), ...ScopeSchema }),
]);

/** One planet, station, or waypoint. */
export const PlanetSchema = z.object({
  id: PlanetIdSchema,
  name: z.string(),
  capturable: z.boolean(),
  owner: SideSchema.nullable(),
  winMultiplier: z.number(),
  lossMultiplier: z.number(),
  bonuses: z.array(BonusSchema),
  capital: SideSchema.optional(),
  hero: z.string().optional(),
  layout: LayoutSchema,
  battle: BattleLinkSchema.optional(),
  fallbackBattle: MapModeSchema.optional(),
});
export type Planet = z.infer<typeof PlanetSchema>;

const MatchupOverrideSchema = z.object({
  planets: z.record(z.string(), z.object({ owner: SideSchema.nullable().optional(), capital: SideSchema.nullable().optional() })),
  fleetStart: z.object({ a: PlanetIdSchema.optional(), b: PlanetIdSchema.optional() }).optional(),
});

/** A validated galaxy. */
export const GalaxySchema = z.object({
  id: SlugSchema,
  name: z.string(),
  description: z.string().optional(),
  planetScale: z.number().optional(),
  cameraZoom: z.number().optional(),
  planets: z.array(PlanetSchema),
  lanes: z.array(z.tuple([PlanetIdSchema, PlanetIdSchema])),
  fleetStart: perSide(PlanetIdSchema),
  matchups: z.record(z.string(), MatchupOverrideSchema).optional(),
  spaceBattle: BattleLinkSchema,
  fallbackBattle: MapModeSchema.optional(),
});
export type Galaxy = z.infer<typeof GalaxySchema>;
