// Everything a seat (or the server) can ask the campaign to do (mirrors gc-domain command.rs).
import { z } from "zod";
import { CountSchema, PlanetIdSchema, PlayerIdSchema, ShipIdSchema, SideSchema, SlugSchema, perSide } from "./primitives.js";
import { ModEntrySchema } from "./settings.js";
import { HealthSchema, ModSyncSchema } from "./view.js";

/** One player's line in a battle report. */
export const PlayerStatSchema = z.object({
  player: PlayerIdSchema,
  kills: CountSchema.nullable(),
  assists: CountSchema.nullable(),
  eliminations: CountSchema,
  deaths: CountSchema,
  score: CountSchema.nullable(),
  placement: CountSchema.nullable(),
});

/** A battle result as the host or plugin reports it. */
export const ReportSchema = z.object({
  durationSeconds: z.number().nullable(),
  players: z.array(PlayerStatSchema),
  used: perSide(z.record(z.string(), CountSchema)),
  /** Bot quota that died, per side and item; reports the client builds leave it out. */
  botUsed: perSide(z.record(z.string(), CountSchema)).optional(),
});
export type Report = z.infer<typeof ReportSchema>;

/** A request to change the campaign. */
export const CommandSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("join"), name: z.string() }),
  z.object({ type: z.literal("switchSide"), side: SideSchema }),
  z.object({ type: z.literal("leave") }),
  z.object({ type: z.literal("setKyberIdentity"), userId: z.string(), persona: z.string() }),
  ModSyncSchema.extend({ type: z.literal("reportModSync") }),
  z.object({ type: z.literal("editSettings"), patch: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal("kick"), player: PlayerIdSchema }),
  z.object({ type: z.literal("ban"), player: PlayerIdSchema }),
  z.object({ type: z.literal("assignSide"), player: PlayerIdSchema, side: SideSchema.nullable() }),
  z.object({ type: z.literal("setCoopSide"), side: SideSchema }),
  z.object({ type: z.literal("setMods"), mods: z.array(ModEntrySchema) }),
  z.object({ type: z.literal("start"), commanders: perSide(PlayerIdSchema.nullable()) }),
  z.object({ type: z.literal("pauseClock") }),
  z.object({ type: z.literal("resumeClock") }),
  z.object({ type: z.literal("setOrder"), ship: ShipIdSchema, to: PlanetIdSchema }),
  z.object({ type: z.literal("clearOrder"), ship: ShipIdSchema }),
  z.object({ type: z.literal("buyShip"), planet: PlanetIdSchema }),
  z.object({ type: z.literal("buyItem"), item: SlugSchema }),
  z.object({ type: z.literal("confirmTurn") }),
  z.object({ type: z.literal("skipTurn") }),
  z.object({ type: z.literal("reopenTurn") }),
  z.object({ type: z.literal("shopVote"), item: SlugSchema }),
  z.object({ type: z.literal("clearShopVote") }),
  z.object({ type: z.literal("fleetVote"), ship: ShipIdSchema, to: PlanetIdSchema }),
  z.object({ type: z.literal("holdVote"), hold: z.boolean().nullable() }),
  z.object({ type: z.literal("callElection") }),
  z.object({ type: z.literal("stand") }),
  z.object({ type: z.literal("castBallot"), candidate: PlayerIdSchema }),
  z.object({ type: z.literal("handOver"), successor: PlayerIdSchema }),
  z.object({ type: z.literal("surrender") }),
  z.object({ type: z.literal("winBattle") }),
  ReportSchema.extend({ type: z.literal("reportBattle"), winner: SideSchema }),
  // The battle server's status, flattened next to the tag.
  z.discriminatedUnion("state", [
    z.object({ type: z.literal("setBattleHost"), state: z.literal("starting") }),
    z.object({ type: z.literal("setBattleHost"), state: z.literal("ready"), serverId: z.string() }),
    z.object({ type: z.literal("setBattleHost"), state: z.literal("failed"), message: z.string() }),
  ]),
  z.object({ type: z.literal("tick") }),
  z.object({ type: z.literal("presence"), player: PlayerIdSchema, connected: z.boolean() }),
  z.object({ type: z.literal("health"), player: PlayerIdSchema, health: HealthSchema }),
  z.object({ type: z.literal("bindHost"), player: PlayerIdSchema }),
  z.object({ type: z.literal("setServerMods"), mods: z.array(ModEntrySchema) }),
  z.object({ type: z.literal("endByHost"), name: z.string().nullable() }),
  z.object({ type: z.literal("reload") }),
]);
export type Command = z.infer<typeof CommandSchema>;
export type CommandType = Command["type"];
