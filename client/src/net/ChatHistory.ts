// The chat lines this seat may read, in log order, merged from the connect history and each new line.
import type { ChatLine, ChatRefusal } from "./wire/chat.js";

/** Lines kept; the server sends at most 100 on connect, so this holds a reconnect's worth on top. */
const KEEP = 200;

/** Why the seat's last line was not taken, and when the client heard. */
export type ChatNotice = { reason: ChatRefusal; at: number };

/** Immutable chat window; `merge` returns a new history so stores can publish it. */
export class ChatHistory {
  private constructor(
    readonly lines: readonly ChatLine[],
    /** The server's latest refusal of this seat's line, or null. */
    readonly notice: ChatNotice | null,
  ) {}

  /** No lines yet. */
  static empty(): ChatHistory {
    return new ChatHistory([], null);
  }

  /** The history with `incoming` added; a line already held (same `seq`) is not added twice. */
  merge(incoming: readonly ChatLine[]): ChatHistory {
    const held = new Set(this.lines.map((line) => line.seq));
    const fresh = incoming.filter((line) => !held.has(line.seq));
    if (fresh.length === 0) return this;
    const lines = [...this.lines, ...fresh].sort((a, b) => a.seq - b.seq).slice(-KEEP);
    return new ChatHistory(lines, this.notice);
  }

  /** The history with the server's refusal of this seat's last line. */
  refused(reason: ChatRefusal, at: number): ChatHistory {
    return new ChatHistory(this.lines, { reason, at });
  }
}
