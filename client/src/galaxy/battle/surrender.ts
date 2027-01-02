// Who sees the Surrender and Win buttons on a live battle.
import type { Play } from "@shared/game/play.js";

/** What the buttons depend on. */
export type SurrenderInput = {
  play: Play;
  /** True when the viewer commands their side. */
  isCommander: boolean;
  /** Other connected people in the campaign, observers included. */
  others: number;
  /** True when the battle involves the viewer's side. */
  participates: boolean;
  /** True in a dev build of a campaign with battle cheats on. */
  cheats: boolean;
};

/** With cheats anyone in the battle; otherwise singleplayer any battle, co-op only a commander alone in the match, PvP nobody. */
export function maySurrender({ play, isCommander, others, participates, cheats }: SurrenderInput): boolean {
  if (!participates) return false;
  if (cheats || play === "singleplayer") return true;
  return play === "coop" && isCommander && others === 0;
}

/** The instant win is a cheat only: anyone in the battle gets it while cheats are on. */
export function mayWin({ participates, cheats }: Pick<SurrenderInput, "participates" | "cheats">): boolean {
  return participates && cheats;
}
