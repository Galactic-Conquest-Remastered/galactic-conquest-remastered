// Turns chat lines into the rows the chat window draws: name color, channel tag, and refusal copy.
import type { ChatChannel, ChatLine, ChatRefusal } from "../net/wire/chat.js";
import type { Side } from "../net/wire/primitives.js";

/** How a speaker's name is colored: own side, the other side, the host, or neither. */
export type ChatTone = "own" | "foe" | "host" | "plain";

/** One drawn chat row. */
export type ChatRow = {
  key: string;
  name: string;
  text: string;
  tone: ChatTone;
  /** The line's channel when it differs from the open tab, else null. */
  tag: string | null;
  /** A local presence line ("X joined"), not something a player said. */
  system?: boolean;
};

/** A player who appeared in the roster, placed after the chat line that was newest at the time. */
export type PresenceLine = {
  id: number;
  name: string;
  /** Seq of the newest chat line when the player appeared; 0 before any line. */
  afterSeq: number;
};

/** Who is reading: their side and the host's seat. */
export type ChatViewer = {
  side: Side | null;
  hostId: string | null;
};

/** Short text for each refusal; shown in the chat bar. */
const REFUSALS: Record<ChatRefusal, string> = {
  "rate-limited": "Slow down",
  empty: "Nothing to send",
  "too-long": "Message too long",
  "no-team": "Pick a side to use team chat",
};

/** Maps chat lines and refusals to what the window shows. */
export class ChatRows {
  static readonly instance = new ChatRows();

  private constructor() {}

  /** Every held line as a row for a viewer with `tab` open; the history already caps the count. */
  build(lines: readonly ChatLine[], viewer: ChatViewer, tab: ChatChannel): ChatRow[] {
    return lines.map((line) => {
      const row = { key: String(line.seq), name: line.name, text: line.text };
      // A server notice about someone reads like a presence line.
      if (line.player === null) return { ...row, tone: "plain", tag: null, system: true };
      return { ...row, tone: this.tone(line, viewer), tag: line.channel === tab ? null : line.channel === "all" ? "All" : "Team" };
    });
  }

  /** Chat rows with each presence line slotted in after the chat line that was newest when it happened. */
  withPresence(lines: readonly ChatLine[], rows: readonly ChatRow[], presence: readonly PresenceLine[]): ChatRow[] {
    const out: ChatRow[] = [];
    let next = 0;
    const flushUpTo = (seq: number) => {
      while (next < presence.length && presence[next]!.afterSeq < seq) out.push(this.presenceRow(presence[next++]!));
    };
    rows.forEach((row, index) => {
      flushUpTo(lines[index]!.seq);
      out.push(row);
    });
    flushUpTo(Number.POSITIVE_INFINITY);
    return out;
  }

  /** Names that are in `next` but were not in `known` (player ids), in roster order. */
  joined(known: ReadonlySet<string>, next: readonly { id: string; name: string }[]): string[] {
    return next.filter((player) => !known.has(player.id)).map((player) => player.name);
  }

  /** The bar text for a refusal. */
  refusal(reason: ChatRefusal): string {
    return REFUSALS[reason];
  }

  /** A presence line as a row. */
  private presenceRow(line: PresenceLine): ChatRow {
    return { key: `p${line.id}`, name: line.name, text: "joined", tone: "plain", tag: null, system: true };
  }

  /** The speaker's name color for this viewer. */
  private tone(line: ChatLine, viewer: ChatViewer): ChatTone {
    if (viewer.hostId !== null && line.player === viewer.hostId) return "host";
    if (viewer.side === null || line.side === null) return "plain";
    return line.side === viewer.side ? "own" : "foe";
  }
}
