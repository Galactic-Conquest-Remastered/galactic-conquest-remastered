// When the closed chat opens by itself for a new line (anyone's, the reader's own included), and when it fades out again.
import type { ChatLine } from "../net/wire/chat.js";

/** Idle time after the newest line before the chat starts to fade. */
export const PEEK_MS = 6000;
/** Length of the fade-out once the idle time is up. */
export const PEEK_FADE_MS = 250;

/** Newest line seen and when the open chat starts to fade (null while it is closed). */
export type PeekState = { lastSeq: number; fadeAt: number | null };

/** How the closed map chat shows at a moment. */
export type PeekPhase = "hidden" | "shown" | "fading";

/** Pure peek rules; the window keeps the state and schedules the next change. */
export class ChatPeek {
  static readonly instance = new ChatPeek();

  private constructor() {}

  /** The state for the lines held when the window mounts: those never open it. */
  seed(lines: readonly ChatLine[]): PeekState {
    return { lastSeq: lines.at(-1)?.seq ?? 0, fadeAt: null };
  }

  /** The state after `lines`: a fresh line opens the chat and restarts the idle time. */
  next(state: PeekState, lines: readonly ChatLine[], now: number, serverNow: number): PeekState {
    const unseen = lines.filter((line) => line.seq > state.lastSeq);
    if (unseen.length === 0) return state;
    const lastSeq = unseen.at(-1)!.seq;
    // A line from history (connect or reconnect) is too old to announce.
    const opens = unseen.some((line) => serverNow - line.at < PEEK_MS);
    return { lastSeq, fadeAt: opens ? now + PEEK_MS : state.fadeAt };
  }

  /** The state once the player sent a line and the input closed: the chat stays open for the idle time. */
  hold(state: PeekState, now: number): PeekState {
    return { ...state, fadeAt: now + PEEK_MS };
  }

  /** The state once the player has opened and closed the chat without sending: it stays closed. */
  dismiss(state: PeekState): PeekState {
    return state.fadeAt === null ? state : { ...state, fadeAt: null };
  }

  /** How the closed chat shows at `now`. */
  phase(state: PeekState, now: number): PeekPhase {
    if (state.fadeAt === null || now >= state.fadeAt + PEEK_FADE_MS) return "hidden";
    return now < state.fadeAt ? "shown" : "fading";
  }

  /** Milliseconds from `now` until the phase next changes, or null when nothing is pending. */
  untilChange(state: PeekState, now: number): number | null {
    if (state.fadeAt === null) return null;
    if (now < state.fadeAt) return state.fadeAt - now;
    const end = state.fadeAt + PEEK_FADE_MS;
    return now < end ? end - now : null;
  }
}
