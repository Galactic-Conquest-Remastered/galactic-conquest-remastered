// HTTP request and response bodies on `/v1` (mirrors gc-protocol http.rs and the gc-server routes).
import { z } from "zod";
import { PlaySchema } from "@shared/game/play.js";
import { CountSchema, PhaseNameSchema, PlayerIdSchema, SlugSchema, perSide } from "./primitives.js";

/** `GET /v1/health`. */
export const HealthBodySchema = z.object({ ok: z.literal(true), builtAt: z.number().nullable() });

/** `GET /v1/campaigns/:id/info`: public facts about a campaign. */
export const InfoSchema = z.object({
  /** The server's wire protocol; hosts from before the version check report none. */
  protocol: CountSchema.optional(),
  name: z.string(),
  factions: perSide(z.object({ id: SlugSchema, name: z.string() })),
  matchID: z.string(),
  players: CountSchema,
  max: CountSchema,
  phase: PhaseNameSchema,
  joinPasswordRequired: z.boolean(),
  hostingMode: z.enum(["local", "dedicated"]),
  /** Hosts from before co-op report none; only their multiplayer ones can be reached, and those were PvP. */
  play: PlaySchema.default("pvp"),
  modsEditable: z.boolean(),
  galaxy: z.object({ name: z.string(), planetCount: CountSchema }),
});
export type Info = z.infer<typeof InfoSchema>;

/** `GET /v1/campaigns`. */
export const CampaignListSchema = z.object({ campaigns: z.array(InfoSchema) });

/** `POST /v1/campaigns/:id/join` body. */
export const JoinRequestSchema = z.object({ name: z.string(), password: z.string().nullable().optional() });
export type JoinRequest = z.infer<typeof JoinRequestSchema>;

/** `POST /v1/campaigns/:id/join` response: the new seat and its credentials. */
export const JoinResponseSchema = z.object({ matchID: z.string(), playerID: PlayerIdSchema, credentials: z.string() });
export type JoinResponse = z.infer<typeof JoinResponseSchema>;

/** A seat proving itself on `battle/ticket` and `host/leave`. */
export const SeatProofSchema = z.object({ playerID: PlayerIdSchema, credentials: z.string() });
export type SeatProof = z.infer<typeof SeatProofSchema>;

/** What to do with a campaign's saves. `load` is for singleplayer only. */
export const SaveActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("list") }),
  z.object({ type: z.literal("create"), name: z.string() }),
  z.object({ type: z.literal("overwrite"), saveId: z.string(), name: z.string() }),
  z.object({ type: z.literal("rename"), saveId: z.string(), name: z.string() }),
  z.object({ type: z.literal("delete"), saveId: z.string() }),
  z.object({ type: z.literal("load"), saveId: z.string() }),
]);
export type SaveAction = z.infer<typeof SaveActionSchema>;

/** `POST /v1/campaigns/:id/saves`: the host reads or changes the campaign's saves. */
export const SavesRequestSchema = SeatProofSchema.extend({ action: SaveActionSchema });
export type SavesRequest = z.infer<typeof SavesRequestSchema>;

/** One save: its name, the campaign turn it holds, and when it was written (ms since the Unix epoch). */
export const SaveSummarySchema = z.object({ id: z.string(), name: z.string(), turn: CountSchema, savedAt: z.number() });
export type SaveSummary = z.infer<typeof SaveSummarySchema>;

/** The saves route's reply, newest first. */
export const SaveListSchema = z.object({ saves: z.array(SaveSummarySchema) });
export type SaveList = z.infer<typeof SaveListSchema>;

/** `POST /v1/campaigns/:id/battle/ticket` response. */
export const BattleTicketSchema = z.object({ serverId: z.string(), password: z.string(), nonce: z.string() });
export type BattleTicket = z.infer<typeof BattleTicketSchema>;

/** A host content file the server skipped. */
const ContentProblemSchema = z.object({ file: z.string(), messages: z.array(z.string()) });

/** `GET /v1/content/galaxies`. */
export const GalaxyListSchema = z.object({
  galaxies: z.array(
    z.object({
      id: SlugSchema,
      name: z.string(),
      planetCount: CountSchema,
      supportsCapitals: z.boolean(),
      builtin: z.boolean(),
    }),
  ),
  errors: z.array(ContentProblemSchema),
});
export type GalaxyList = z.infer<typeof GalaxyListSchema>;
export type GalaxySummary = GalaxyList["galaxies"][number];

/** `GET /v1/content/factions`. */
export const FactionListSchema = z.object({
  factions: z.array(z.object({ id: SlugSchema, name: z.string(), builtin: z.boolean() })),
  errors: z.array(ContentProblemSchema),
});
export type FactionList = z.infer<typeof FactionListSchema>;
export type FactionSummary = FactionList["factions"][number];

/** `GET /v1/content/factions/:id`: the faction file and its default-balance shop, passed through as JSON. */
export const FactionDetailSchema = z.object({
  faction: z.record(z.string(), z.unknown()),
  shopCatalog: z.record(z.string(), z.unknown()),
});

/** The JSON error every failing route returns. */
export const ErrorBodySchema = z.object({ error: z.object({ code: z.string(), message: z.string() }) });
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

/** `GET /v1/auth/host/status`. */
export const HostStatusSchema = z.object({ registered: z.boolean() });

/** `POST /v1/auth/host/register/start` body and response. */
export const RegisterStartSchema = z.object({ userIdentifier: z.string(), registrationRequest: z.string() });
export const RegisterStartedSchema = z.object({ registrationResponse: z.string() });

/** `POST /v1/auth/host/register/finish` body. */
export const RegisterFinishSchema = z.object({ registrationRecord: z.string() });

/** `POST /v1/auth/host/login/start` body and response. */
export const LoginStartSchema = z.object({ userIdentifier: z.string(), startLoginRequest: z.string() });
export const LoginStartedSchema = z.object({ loginId: z.string(), loginResponse: z.string() });

/** `POST /v1/auth/host/login/finish` body: the OPAQUE proof plus the seat to make host. */
export const LoginFinishSchema = z.object({
  loginId: z.string(),
  finishLoginRequest: z.string(),
  matchID: z.string(),
  playerID: PlayerIdSchema,
  credentials: z.string(),
});

/** `POST /v1/auth/host/login/finish` response. */
export const LoginFinishedSchema = z.object({
  session: z.object({ sessionKey: z.string(), matchID: z.string(), playerID: PlayerIdSchema }),
});
export type HostSession = z.infer<typeof LoginFinishedSchema>["session"];
