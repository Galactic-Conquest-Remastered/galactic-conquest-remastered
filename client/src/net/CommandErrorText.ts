// Readable text for a failed command: the server's reject reason, or why no answer came.
import type { CommandError } from "./PendingCommands.js";
import type { CallBlock, HandOverBlock, Reject, RejectCode } from "./wire/reject.js";

/** One sentence per reject code (mirrors the gc-domain reject messages). */
const REJECT_TEXT: Record<RejectCode, string> = {
  "not-allowed": "You are not allowed to do that.",
  "wrong-phase": "That is not available right now.",
  ended: "The campaign has ended.",
  "unknown-player": "Your seat is not in this campaign.",
  "already-joined": "You already joined.",
  full: "The campaign is full.",
  "side-full": "That side is full.",
  "bad-name": "That name is not valid.",
  "not-on-side": "You are not playing on a side.",
  "not-commander": "Only the commander may do that.",
  "commander-cannot": "The commander may not do that.",
  "turn-ended": "Your side already ended its turn.",
  "turn-open": "Your side has not ended its turn.",
  "unknown-ship": "That ship is not on the board.",
  "illegal-jump": "Fleets jump one lane per turn to an open planet.",
  "another-ship-moving": "Only one fleet can move per turn.",
  "no-ship": "Your side has no ship on the board.",
  "ship-limit": "Your side is at its fleet limit.",
  "ship-cooldown": "Your side bought a ship too recently to buy another.",
  "bad-build-planet": "Ships are built only on an owned, empty shipyard.",
  "not-enough-credits": "Not enough credits in team treasury.",
  "shop-disabled": "The shop is turned off for this campaign.",
  "unknown-item": "That shop item does not exist.",
  "item-locked": "Conquer its planet to unlock this.",
  "item-finished": "Nothing left to buy here.",
  "bad-vote-target": "That vote target is one lane away from the ship.",
  "election-blocked": "A petition cannot be called now.",
  "hand-over-blocked": "Command cannot be handed over now.",
  "bad-successor": "That player cannot take command.",
  "no-petition": "No petition is open.",
  "no-ballot": "No ballot is open.",
  "not-a-candidate": "That player is not on the ballot.",
  "bad-identity": "Your Battlefront identity is not valid.",
  "identity-taken": "Another seat already uses that Battlefront identity.",
  "bad-mod-sync": "The mod sync report does not match the mod list.",
  "bad-mods": "The mod list is not valid.",
  "mods-locked": "Mods are fixed on this server.",
  "bad-settings": "Those settings are not valid.",
  "not-enough-players": "Not enough players to start.",
  "bad-commander-pick": "The named commander is not on that side.",
  "no-battle": "No battle is being fought.",
  "not-a-participant": "That side is not fighting this battle.",
  "bad-report": "The battle report is not valid.",
  "not-expired": "The turn timer has not run out.",
  "not-singleplayer": "Surrender is only possible against the AI.",
  "setup-locked": "The galaxy and factions are fixed once the campaign starts.",
  unreadable: "The server could not read that command.",
  "rate-limited": "Too many commands at once. Try again in a moment.",
  "waiting-for-players": "Paused until every team has a player.",
  "not-alone": "Surrender is only possible while you are alone in the match.",
  "cheats-off": "Battle cheats are off for this campaign.",
  "ai-side": "The AI plays that side.",
};

/** Why a petition is blocked. */
const CALL_BLOCK_TEXT: Record<CallBlock, string> = {
  active: "A petition or ballot is already running.",
  "team-too-small": "Your side has too few players for a petition.",
  immunity: "The new commander is still immune.",
  cooldown: "Wait a turn before calling another petition.",
  "too-late": "Too close to the end of the turn to call a petition.",
};

/** Why a hand-over is blocked. */
const HAND_OVER_BLOCK_TEXT: Record<HandOverBlock, string> = {
  election: "A petition or ballot is running.",
  "winner-waiting": "Another player won the ballot and takes office next turn.",
};

/** Maps command failures to UI text. */
export class CommandErrorText {
  private static _instance: CommandErrorText | undefined;

  private constructor() {}

  /** Shared text mapper. */
  static get instance(): CommandErrorText {
    CommandErrorText._instance ??= new CommandErrorText();
    return CommandErrorText._instance;
  }

  /** Text for one failure. */
  of(error: CommandError): string {
    if (error.kind === "offline") return "Not connected to the campaign server. Try again.";
    if (error.kind === "timeout") return "The server did not answer. Try again.";
    return this.reject(error.reason);
  }

  /** Text for one reject reason, with its detail when it has one. */
  reject(reason: Reject): string {
    if (reason.code === "election-blocked") return CALL_BLOCK_TEXT[reason.detail];
    if (reason.code === "hand-over-blocked") return HAND_OVER_BLOCK_TEXT[reason.detail];
    if (reason.code === "bad-mods" || reason.code === "bad-settings") return `${REJECT_TEXT[reason.code]} ${reason.detail}`;
    return REJECT_TEXT[reason.code];
  }
}
