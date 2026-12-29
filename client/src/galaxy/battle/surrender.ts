// Who sees the Surrender button on a live battle.
import type { Play } from "@shared/game/play.js";

/** What the button depends on. */
export type SurrenderInput = {
  play: Play;
  /** True when the viewer commands their side. */
  isCommander: boolean;
  /** Other connected people in the campaign, observers included. */
  others: number;
  /** True when the battle involves the viewer's side. */
  participates: boolean;
};

/** Singleplayer surrenders any battle; co-op only its commander while alone in the match; PvP nobody. */
export function maySurrender({ play, isCommander, others, participates }: SurrenderInput): boolean {
  if (!participates) return false;
  if (play === "singleplayer") return true;
  return play === "coop" && isCommander && others === 0;
}
