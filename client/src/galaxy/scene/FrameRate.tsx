// F2 frame rate readout for the galaxy map: averages real WebGL frames and writes the text without React renders.
import { useRef, type RefObject } from "react";
import { useFrame } from "@react-three/fiber";
import { Maybe } from "true-myth";

/** Averaged frame rate over one sample window. */
export type FrameRateReading = { fps: number; frameMs: number };

const WINDOW_SECONDS = 0.5;

/** Averages frame times and yields one reading per half-second window. */
export class FrameRateMeter {
  private frames = 0;
  private elapsed = 0;

  /** Adds one frame's duration; returns the window's reading once the window is full. */
  sample(dt: number): Maybe<FrameRateReading> {
    this.frames += 1;
    this.elapsed += dt;
    if (this.elapsed < WINDOW_SECONDS) return Maybe.nothing();
    const reading = { fps: this.frames / this.elapsed, frameMs: (this.elapsed / this.frames) * 1000 };
    this.frames = 0;
    this.elapsed = 0;
    return Maybe.just(reading);
  }
}

/** Readout text, e.g. `144 FPS` and `6.9 MS`. */
export function frameRateText(reading: FrameRateReading): { fps: string; frameMs: string } {
  return { fps: `${Math.round(reading.fps)} FPS`, frameMs: `${reading.frameMs.toFixed(1)} MS` };
}

/** Inside the Canvas: measures each drawn frame and updates the readout element. */
export function FrameRateProbe({ target }: { target: RefObject<HTMLDivElement | null> }) {
  const meter = useRef(new FrameRateMeter());
  useFrame((_, dt) => {
    meter.current.sample(dt).match({
      Just: (reading) => writeReading(target.current, reading),
      Nothing: () => undefined,
    });
  });
  return null;
}

// Writes the two readout cells in place.
function writeReading(el: HTMLDivElement | null, reading: FrameRateReading): void {
  if (!el) return;
  const text = frameRateText(reading);
  const [fps, frameMs] = el.children;
  if (fps) fps.textContent = text.fps;
  if (frameMs) frameMs.textContent = text.frameMs;
}

/** HUD-style readout box; the probe fills it in. */
export function FrameRateView({ elRef }: { elRef: RefObject<HTMLDivElement | null> }) {
  return (
    <div className="gx-fps" ref={elRef} aria-label="Frame rate">
      <span>-- FPS</span>
      <span>-- MS</span>
    </div>
  );
}
