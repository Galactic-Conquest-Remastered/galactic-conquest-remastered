// Sets how much sharp-bake work a frame takes on, from how much the last baking frame was slowed by it.

/** Cost per frame, in PlanetBaker units of about 1 ms of GPU time on a fast card. */
export const MIN_BUDGET = 1;
export const MAX_BUDGET = 5;
const START_BUDGET = 2;
const GROWTH = 0.5;
// A baking frame counts as slowed past the usual frame time by this ratio plus this slack.
const SLOW_RATIO = 1.25;
const SLOW_SLACK_MS = 2;
// A hidden tab or a load hitch must not skew the usual frame time.
const MAX_FRAME_MS = 100;
const USUAL_EASE = 0.1;

/** Per-frame budget for gradual sharp bakes: halves when baking slows frames, creeps back up when it does not. */
export class BakePacer {
  static readonly instance = new BakePacer();

  private lastMs: number | undefined;
  private usualMs = 0;
  private budget = START_BUDGET;
  private drew = false;

  /** Records a frame at `nowMs`; further calls for the same frame do nothing. */
  tick(nowMs: number): void {
    if (nowMs === this.lastMs) return;
    const frameMs = this.lastMs === undefined ? undefined : Math.min(nowMs - this.lastMs, MAX_FRAME_MS);
    this.lastMs = nowMs;
    const drew = this.drew;
    this.drew = false;
    if (frameMs === undefined) return;
    if (!drew) {
      this.usualMs = this.usualMs === 0 ? frameMs : this.usualMs + (frameMs - this.usualMs) * USUAL_EASE;
      return;
    }
    const slowed = this.usualMs > 0 && frameMs > this.usualMs * SLOW_RATIO + SLOW_SLACK_MS;
    this.budget = slowed ? Math.max(MIN_BUDGET, this.budget / 2) : Math.min(MAX_BUDGET, this.budget + GROWTH);
  }

  /** Cost to draw this frame; the caller is expected to draw it. */
  take(): number {
    this.drew = true;
    return this.budget;
  }
}
