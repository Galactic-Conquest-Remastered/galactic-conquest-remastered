// Why the server refused a command: one code per rule (mirrors gc-domain reject.rs).
import { z } from "zod";

/** Why a petition cannot be called. */
export const CallBlockSchema = z.enum(["active", "team-too-small", "immunity", "cooldown", "too-late"]);
export type CallBlock = z.infer<typeof CallBlockSchema>;

/** Why the commander cannot hand over the office. */
export const HandOverBlockSchema = z.enum(["election", "winner-waiting"]);
export type HandOverBlock = z.infer<typeof HandOverBlockSchema>;

/** Codes without a detail. */
const PLAIN_CODES = [
  "not-allowed",
  "wrong-phase",
  "ended",
  "unknown-player",
  "already-joined",
  "full",
  "side-full",
  "bad-name",
  "not-on-side",
  "not-commander",
  "commander-cannot",
  "turn-ended",
  "turn-open",
  "unknown-ship",
  "illegal-jump",
  "another-ship-moving",
  "no-ship",
  "ship-limit",
  "ship-cooldown",
  "bad-build-planet",
  "not-enough-credits",
  "shop-disabled",
  "unknown-item",
  "item-locked",
  "item-finished",
  "bad-vote-target",
  "bad-successor",
  "no-petition",
  "no-ballot",
  "not-a-candidate",
  "bad-identity",
  "identity-taken",
  "bad-mod-sync",
  "mods-locked",
  "not-enough-players",
  "bad-commander-pick",
  "no-battle",
  "not-a-participant",
  "bad-report",
  "not-expired",
  "not-singleplayer",
  "setup-locked",
  "rate-limited",
  "waiting-for-players",
  "not-alone",
  "cheats-off",
  "ai-side",
] as const;

/** A refused command; the campaign did not change. */
export const RejectSchema = z.discriminatedUnion("code", [
  z.object({ code: z.enum(PLAIN_CODES) }),
  z.object({ code: z.literal("election-blocked"), detail: CallBlockSchema }),
  z.object({ code: z.literal("hand-over-blocked"), detail: HandOverBlockSchema }),
  z.object({ code: z.literal("bad-mods"), detail: z.string() }),
  z.object({ code: z.literal("bad-settings"), detail: z.string() }),
  z.object({ code: z.literal("unreadable"), detail: z.string() }),
]);
export type Reject = z.infer<typeof RejectSchema>;
export type RejectCode = Reject["code"];
