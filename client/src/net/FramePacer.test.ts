// FramePacer: frames over the per-second budget wait for the next window, in order, and reset drops them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FRAMES_PER_SECOND, FramePacer } from "./FramePacer.js";

/** A pacer that records what it put on the wire. */
function recordingPacer(): { pacer: FramePacer; sent: string[] } {
  const sent: string[] = [];
  return { pacer: new FramePacer((frame) => sent.push(frame)), sent };
}

describe("FramePacer", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("sends frames at once while the window has budget", () => {
    const { pacer, sent } = recordingPacer();

    pacer.push("a");
    pacer.push("b");

    expect(sent).toEqual(["a", "b"]);
  });

  it("holds frames over the budget until the next window", () => {
    const { pacer, sent } = recordingPacer();

    for (let i = 0; i < FRAMES_PER_SECOND + 5; i += 1) pacer.push(String(i));

    expect(sent).toHaveLength(FRAMES_PER_SECOND);
    expect(pacer.waiting).toBe(5);
  });

  it("sends the held frames in order once the window rolls over", () => {
    const { pacer, sent } = recordingPacer();
    for (let i = 0; i < FRAMES_PER_SECOND + 5; i += 1) pacer.push(String(i));

    vi.advanceTimersByTime(1_000);

    expect(sent).toEqual(Array.from({ length: FRAMES_PER_SECOND + 5 }, (_, i) => String(i)));
  });

  it("never sends more than the budget in any one-second window", () => {
    const { pacer, sent } = recordingPacer();
    for (let i = 0; i < FRAMES_PER_SECOND * 3; i += 1) pacer.push(String(i));

    const totals = [sent.length];
    vi.advanceTimersByTime(1_000);
    totals.push(sent.length);
    vi.advanceTimersByTime(1_000);
    totals.push(sent.length);

    expect(totals).toEqual([FRAMES_PER_SECOND, FRAMES_PER_SECOND * 2, FRAMES_PER_SECOND * 3]);
  });

  it("drops held frames on reset and starts a fresh window", () => {
    const { pacer, sent } = recordingPacer();
    for (let i = 0; i < FRAMES_PER_SECOND + 5; i += 1) pacer.push(String(i));

    pacer.reset();
    pacer.push("auth");
    vi.advanceTimersByTime(5_000);

    expect(sent.at(-1)).toBe("auth");
    expect(sent).toHaveLength(FRAMES_PER_SECOND + 1);
  });
});
