// How a campaign is played: one player against the AI, a team against the AI, or team against team.
import { z } from "zod";

export const PlaySchema = z.enum(["singleplayer", "coop", "pvp"]);
export type Play = z.infer<typeof PlaySchema>;

/** The two multiplayer modes. */
export type TeamPlay = Exclude<Play, "singleplayer">;

/** Each mode as screens name it. */
export const PLAY_LABELS: Record<Play, string> = { singleplayer: "Singleplayer", coop: "Co-op", pvp: "PvP" };

/** The mode of saved data: `play`, else what app 0.1.1's `singleplayer` flag says; its multiplayer was always PvP. */
export function playOf(saved: { play?: unknown; singleplayer?: boolean | undefined }): Play {
  const parsed = PlaySchema.safeParse(saved.play);
  if (parsed.success) return parsed.data;
  return saved.singleplayer === true ? "singleplayer" : "pvp";
}
