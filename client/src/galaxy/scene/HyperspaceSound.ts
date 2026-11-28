// Decides when a jump's enter, inside and exit sounds start and stop, from the gate's flight progress.
import { MOTION_MS_PER_MOVE, MOTION_MS_WINDUP } from "../../net/wire/playback.js";
import { JUMP_PHASES } from "./HyperspaceJump.js";

/** Where the exit clip's burst sits, in ms from its start; it is placed on the exit flash at JUMP_PHASES.travel. */
const EXIT_BURST_MS = 800;
/** Length of the trimmed exit clip, in seconds; a late start past it plays nothing. */
const EXIT_CLIP_S = 2.3;
/** Length of the trimmed enter clip, in seconds; a late start past it plays nothing. It equals the engine wind-up
 * plus the run to the entry flash (1.2 s + 0.874 s), so started with the wind-up it would end on the flash. */
const ENTER_CLIP_S = 2.07;
/** The enter clip starts this long after the wind-up does, so its climax lands once the hull has vanished into the flash
 * rather than while it is still visible flying into the glow. Chosen from the sample, tune by ear. */
const ENTER_DELAY_S = 0.25;

/** Move progress where the exit clip starts so its burst lands on the exit flash. */
const EXIT_START_T = JUMP_PHASES.travel - EXIT_BURST_MS / MOTION_MS_PER_MOVE;

/** What the cues drive: one-shots take their offset into the clip; the inside loop is started and stopped. */
export type HyperspaceSink = {
  enter: (offsetS: number) => void;
  startInside: (offsetS: number) => void;
  stopInside: () => void;
  exit: (offsetS: number) => void;
  /** Fades out the enter clip of a jump that was dropped before it reached hyperspace. */
  cancelEnter: () => void;
};

/** The active jump as the gate reports it, or null when none plays. `windup` is the engine charge 0..1 before launch
 * (0 while the hull still turns); `t` is the move progress once launched. */
export type JumpSample = { key: string; launched: boolean; t: number; windup: number } | null;

/** Per-frame cue state for one jump at a time: enter once, inside only between entry and drop-out, exit once. */
export class HyperspaceSoundCues {
  private key: string | null = null;
  private entered = false;
  private exited = false;
  private inside = false;
  /** True once the hull has gone into hyperspace, after which the enter clip plays out on its own. */
  private reachedEntry = false;

  constructor(private readonly sink: HyperspaceSink) {}

  /** Advances the cues to this frame's sample; a skipped, cancelled or finished jump closes the inside loop. */
  update(sample: JumpSample): void {
    if (!sample || (!sample.launched && sample.windup <= 0)) {
      this.stop();
      return;
    }
    if (sample.key !== this.key) {
      // A different jump replaces the last one: close its loop before the new cues run.
      this.stop();
      this.key = sample.key;
    }
    const P = JUMP_PHASES;
    const windupS = MOTION_MS_WINDUP / 1000;
    // Seconds since the engine wind-up began; the enter clip starts ENTER_DELAY_S into it.
    const sinceChargeS = sample.launched ? windupS + (sample.t * MOTION_MS_PER_MOVE) / 1000 : sample.windup * windupS;
    const enterOffsetS = sinceChargeS - ENTER_DELAY_S;
    if (!this.entered && enterOffsetS >= 0) {
      this.entered = true;
      if (enterOffsetS < ENTER_CLIP_S) this.sink.enter(enterOffsetS);
    }
    if (!sample.launched) return;
    const { t } = sample;
    this.reachedEntry ||= t >= P.entry;
    const wantInside = t >= P.entry && t < P.travel;
    if (wantInside && !this.inside) {
      this.inside = true;
      this.sink.startInside(((t - P.entry) * MOTION_MS_PER_MOVE) / 1000);
    } else if (!wantInside && this.inside) {
      this.inside = false;
      this.sink.stopInside();
    }
    if (!this.exited && t >= EXIT_START_T) {
      this.exited = true;
      const offset = ((t - EXIT_START_T) * MOTION_MS_PER_MOVE) / 1000;
      if (offset < EXIT_CLIP_S) this.sink.exit(offset);
    }
  }

  /** Ends the jump's cues now (unmount or no jump): fades the inside loop out if it is running. */
  stop(): void {
    if (this.inside) this.sink.stopInside();
    // A charge-up dropped before the hull jumped must not play on into an empty jump.
    if (this.entered && !this.reachedEntry) this.sink.cancelEnter();
    this.inside = false;
    this.reachedEntry = false;
    this.key = null;
    this.entered = false;
    this.exited = false;
  }
}
