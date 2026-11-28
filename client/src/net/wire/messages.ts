// WebSocket frames: what a client sends up and what the server sends down, chat included (mirrors gc-protocol lib.rs).
import { z } from "zod";
import { ChatChannelSchema, ChatLineSchema, ChatRefusalSchema } from "./chat.js";
import { CommandSchema } from "./commands.js";
import { CampaignEventSchema } from "./events.js";
import { CountSchema, MillisSchema, PlayerIdSchema } from "./primitives.js";
import { RejectSchema } from "./reject.js";
import { CampaignViewSchema } from "./view.js";

/** Client request ids are positive integers chosen by the client. */
const RequestIdSchema = z.number().int().nonnegative();

/** A frame from a client. */
export const ClientMsgSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("auth"), playerId: PlayerIdSchema, credentials: z.string() }),
  z.object({ type: z.literal("command"), id: RequestIdSchema, command: CommandSchema }),
  z.object({ type: z.literal("ping"), sent: z.number(), rttMs: CountSchema.nullable().optional() }),
  z.object({ type: z.literal("chat"), channel: ChatChannelSchema, text: z.string() }),
]);
export type ClientMsg = z.infer<typeof ClientMsgSchema>;

/** Why the server closed a socket (mirrors gc-protocol `CloseReason`). */
export const ClosedReasonSchema = z.enum([
  "unauthorized",
  "removed",
  "ended",
  "shutdown",
  "flood",
  "auth_timeout",
  "unavailable",
  "bad_message",
  "replaced",
]);
export type ClosedReason = z.infer<typeof ClosedReasonSchema>;

/** A frame from the server. */
export const ServerMsgSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("welcome"), playerId: PlayerIdSchema, protocolVersion: z.number().int().nonnegative().optional() }),
  z.object({ type: z.literal("snapshot"), version: CountSchema, view: CampaignViewSchema }),
  z.object({
    type: z.literal("events"),
    version: CountSchema,
    events: z.array(CampaignEventSchema),
    playbackMs: CountSchema,
  }),
  z.object({ type: z.literal("ack"), id: RequestIdSchema }),
  z.object({ type: z.literal("rejected"), id: RequestIdSchema, reason: RejectSchema }),
  z.object({ type: z.literal("pong"), sent: z.number(), serverTime: MillisSchema }),
  z.object({ type: z.literal("chat"), lines: z.array(ChatLineSchema) }),
  z.object({ type: z.literal("chatRefused"), reason: ChatRefusalSchema }),
  z.object({ type: z.literal("closed"), reason: ClosedReasonSchema }),
]);
export type ServerMsg = z.infer<typeof ServerMsgSchema>;

/** Largest client frame the server reads; bigger frames close the socket. */
export const MAX_CLIENT_FRAME_BYTES = 64 * 1024;
