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
    /** Saves loaded while this log was kept; the map remounts when it grows. */
    readonly loads: number = 0,
  ) {}

  /** An empty log. */
  static empty(): EventLog {
    return new EventLog([], 0, 1);
  }

  /** The log with one more events frame received at `serverNow`. A loaded save drops everything before it: what
   * happened since the save no longer happened. */
  append(version: number, events: readonly CampaignEvent[], playbackMs: number, serverNow: number): EventLog {
    const loaded = events.some((event) => event.type === "saveLoaded");
    const added = events.map((event, index) => ({ seq: this.nextSeq + index, version, index, event, batch: events }));
    const entries = [...(loaded ? [] : this.entries), ...added].slice(-KEEP);
    const held = loaded ? 0 : this.playbackUntil;
    const until = playbackMs > 0 ? Math.max(held, serverNow + playbackMs) : held;
    return new EventLog(entries, until, this.nextSeq + events.length, this.loads + (loaded ? 1 : 0));
  }
}
