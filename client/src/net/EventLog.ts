// The recent events this seat received, numbered in arrival order, with when their playback ends.
import type { CampaignEvent } from "./wire/events.js";

/** One received event. */
export type LoggedEvent = {
  /** Arrival number; grows by one per event and never repeats within a session. */
  seq: number;
  /** State version the event produced. */
  version: number;
  /** Index of the event inside its frame (events of one frame share a version). */
  index: number;
  event: CampaignEvent;
  /** The whole frame, for consumers that read an event's neighbors. */
  batch: readonly CampaignEvent[];
};

/** Events kept; older ones drop off (the effect feeds only need the latest turn or two). */
const KEEP = 64;

/** Immutable recent-events window; `append` returns a new log so stores can publish it. */
export class EventLog {
  private constructor(
    readonly entries: readonly LoggedEvent[],
    /** Server time when the latest frame's animation ends; 0 before any animated frame. */
    readonly playbackUntil: number,
    private readonly nextSeq: number,
  ) {}

  /** An empty log. */
  static empty(): EventLog {
    return new EventLog([], 0, 1);
  }

  /** The log with one more events frame received at `serverNow`. */
  append(version: number, events: readonly CampaignEvent[], playbackMs: number, serverNow: number): EventLog {
    const added = events.map((event, index) => ({ seq: this.nextSeq + index, version, index, event, batch: events }));
    const entries = [...this.entries, ...added].slice(-KEEP);
    const until = playbackMs > 0 ? Math.max(this.playbackUntil, serverNow + playbackMs) : this.playbackUntil;
    return new EventLog(entries, until, this.nextSeq + events.length);
  }
}
