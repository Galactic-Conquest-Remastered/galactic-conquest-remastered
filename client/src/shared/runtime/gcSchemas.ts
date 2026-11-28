// Zod schemas for public GC HTTP JSON bodies (browser-safe).
import { z } from "zod";
import {
  FactionDefinitionStructuralSchema,
  ShopCatalogDataSchema,
} from "../faction/schema.js";
import { GalaxyDefinitionSchema } from "../galaxy/schema.js";
import {
  ConnectionHealthStatusSchema,
  PlayerConnectionHealthSchema,
  TurnPhaseSchema,
} from "../game/schema.js";

export const GcHealthSchema = z.object({ ok: z.literal(true) });

export const FactionNameEntrySchema = z.object({
  id: z.string(),
  name: z.string(),
});

export const GcInfoSchema = z.object({
  name: z.string(),
  factions: z.object({
    a: FactionNameEntrySchema,
    b: FactionNameEntrySchema,
  }),
  matchID: z.string(),
  players: z.number().int().min(0),
  max: z.number().int().min(1),
  phase: z.union([TurnPhaseSchema, z.literal("lobby")]),
  joinPasswordRequired: z.boolean(),
  hostingMode: z.enum(["local", "dedicated"]).default("local"),
  /** True when hosted as a singleplayer campaign against the AI opponent. */
  singleplayer: z.boolean().default(false),
  /** False unless the server lets the host edit mods; absent on older servers. */
  modsEditable: z.boolean().default(false),
  /** Galaxy name and planet count for the resume list; absent when the galaxy did not load. */
  galaxy: z.object({ name: z.string(), planetCount: z.number().int().min(0) }).optional(),
});

export const GcBattleJoinBodySchema = z.object({
  matchID: z.string().min(1),
  playerID: z.string().min(1),
  credentials: z.string().min(1),
});

export const GcBattleJoinResponseSchema = z.object({
  serverId: z.string().min(1),
  password: z.string().min(1),
  nonce: z.string().min(1),
});

export const GcJoinBodySchema = z.object({
  name: z.string().optional(),
  password: z.string().optional(),
  playerID: z.string().optional(),
});

export const GcJoinResponseSchema = z.object({
  matchID: z.string(),
  playerID: z.string(),
  credentials: z.string(),
});

export const GcErrorBodySchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
});

export const GcLibraryErrorSchema = z.object({
  file: z.string(),
  messages: z.array(z.string()),
});

export const GalaxySummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  planetCount: z.number().int().min(0),
  supportsCapitals: z.boolean(),
  source: z.string(),
});

export const GcGalaxiesResponseSchema = z.object({
  galaxies: z.array(GalaxySummarySchema),
  errors: z.array(GcLibraryErrorSchema),
});

export const FactionSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  itemCount: z.number().int().min(0),
  source: z.string(),
});

export const GcFactionsResponseSchema = z.object({
  factions: z.array(FactionSummarySchema),
  errors: z.array(GcLibraryErrorSchema),
});

export const GcFactionDetailResponseSchema = z.object({
  faction: FactionDefinitionStructuralSchema,
  shopCatalog: ShopCatalogDataSchema,
});

export const GcGalaxyDetailSchema = GalaxyDefinitionSchema;

export const GcHeartbeatBodySchema = z.object({
  matchID: z.string().min(1),
  playerID: z.string().min(1),
  credentials: z.string().min(1),
  rttMs: z.number().int().min(0).max(60_000).optional(),
});

export const GcHeartbeatResponseSchema = z.object({
  ok: z.literal(true),
  serverTime: z.number().int(),
  status: ConnectionHealthStatusSchema,
  health: PlayerConnectionHealthSchema,
});

export const HostAuthStatusSchema = z.object({
  registered: z.boolean(),
});

export type GcInfo = z.infer<typeof GcInfoSchema>;
export type GcJoinBody = z.infer<typeof GcJoinBodySchema>;
export type GcJoinResponse = z.infer<typeof GcJoinResponseSchema>;
export type GcHeartbeatBody = z.infer<typeof GcHeartbeatBodySchema>;
export type GcHeartbeatResponse = z.infer<typeof GcHeartbeatResponseSchema>;
export const GcHostLeaveBodySchema = z.object({
  matchID: z.string().min(1),
  playerID: z.string().min(1),
  credentials: z.string().min(1),
});

export const GcHostLeaveResponseSchema = z.object({
  ok: z.literal(true),
  ended: z.boolean(),
});

export type GcApiError = z.infer<typeof GcErrorBodySchema>["error"];
export type GcHostLeaveBody = z.infer<typeof GcHostLeaveBodySchema>;
export type GcHostLeaveResponse = z.infer<typeof GcHostLeaveResponseSchema>;
