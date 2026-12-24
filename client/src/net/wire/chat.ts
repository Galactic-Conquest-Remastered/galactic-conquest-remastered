// Campaign chat on the wire: a line, its channel, the length limit, and refusal codes (mirrors gc-protocol chat.rs).
import { z } from "zod";
import { CountSchema, MillisSchema, PlayerIdSchema, SideSchema } from "./primitives.js";

/** Longest chat line in characters; the server refuses longer lines. */
export const MAX_CHAT_CHARS = 160;

/** Who a chat line is for. */
export const ChatChannelSchema = z.enum(["all", "team"]);
export type ChatChannel = z.infer<typeof ChatChannelSchema>;

/** One line of the campaign chat. */
export const ChatLineSchema = z.object({
  seq: CountSchema,
  at: MillisSchema,
  channel: ChatChannelSchema,
  /** The speaker's side; for a team line, the side that may read it. */
  side: SideSchema.nullable(),
  /** Null for a server notice about someone with no seat. */
  player: PlayerIdSchema.nullable(),
  name: z.string(),
  text: z.string(),
});
export type ChatLine = z.infer<typeof ChatLineSchema>;

/** Why the server refused this seat's chat line. */
export const ChatRefusalSchema = z.enum(["rate-limited", "empty", "too-long", "no-team"]);
export type ChatRefusal = z.infer<typeof ChatRefusalSchema>;
