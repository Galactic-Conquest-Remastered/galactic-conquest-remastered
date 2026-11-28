// Holds the galaxy map to a frame rate cap: decides which display refreshes draw, and asks R3F for those frames.
import { useEffect } from "react";
import { useThree } from "@react-three/fiber";

/** Slack so a refresh that lands a hair early on the cadence still draws. */
const EARLY_MS = 1;

/** Frame cadence for one cap: due once a full interval has passed since the last drawn frame. */
export class FramePacer {
  private last = Number.NEGATIVE_INFINITY;
  private readonly intervalMs: number;

  constructor(fps: number) {
    this.intervalMs = 1000 / fps;
  }

  /** Whether a frame should draw at `nowMs`. */
  isDue(nowMs: number): boolean {
    return nowMs - this.last >= this.intervalMs - EARLY_MS;
  }

  /** Records a drawn frame; keeps the cadence, or restarts it from now after a stall. */
  markDrawn(nowMs: number): void {
    const behind = nowMs - this.last > this.intervalMs * 2;
    this.last = behind ? nowMs : this.last + this.intervalMs;
  }
}

/** Inside a Canvas on `frameloop="demand"`: requests one frame each time the cap allows. */
export function CappedFrameLoop({ fps }: { fps: number }) {
  const invalidate = useThree((state) => state.invalidate);
  useEffect(() => {
    const pacer = new FramePacer(fps);
    let raf = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (!pacer.isDue(now)) return;
      pacer.markDrawn(now);
      invalidate();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [fps, invalidate]);
  return null;
}
