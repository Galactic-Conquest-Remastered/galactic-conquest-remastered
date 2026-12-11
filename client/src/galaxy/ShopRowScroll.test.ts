// Vitest coverage for shop row glide scrolling and peek geometry.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ShopRowScroll } from "./ShopRowScroll.js";

const scroll = ShopRowScroll.instance;

function fakeRow(opts: {
  scrollLeft: number;
  clientWidth: number;
  scrollWidth: number;
  rowRect: { left: number; right: number };
}): HTMLElement {
  const row = document.createElement("div");
  Object.defineProperty(row, "scrollLeft", { value: opts.scrollLeft, writable: true });
  Object.defineProperty(row, "clientWidth", { value: opts.clientWidth });
  Object.defineProperty(row, "scrollWidth", { value: opts.scrollWidth });
  row.getBoundingClientRect = () =>
    ({
      left: opts.rowRect.left,
      right: opts.rowRect.right,
      top: 0,
      bottom: 620,
      width: opts.rowRect.right - opts.rowRect.left,
      height: 620,
      x: opts.rowRect.left,
      y: 0,
      toJSON: () => ({}),
    }) as DOMRect;
  Object.defineProperty(row, "isConnected", { value: true });
  return row;
}

function fakeCard(left: number, right: number): HTMLElement {
  const card = document.createElement("button");
  card.getBoundingClientRect = () =>
    ({ left, right, top: 0, bottom: 620, width: right - left, height: 620, x: left, y: 0, toJSON: () => ({}) }) as DOMRect;
  return card;
}

/** Animation frames queued by the glide; `runFrames` plays them 16ms apart. */
let frames: FrameRequestCallback[] = [];
let clock = 0;

function runFrames(limit = 500): void {
  for (let i = 0; i < limit && frames.length > 0; i++) {
    const due = frames;
    frames = [];
    clock += 16;
    for (const cb of due) cb(clock);
  }
}

function longRow(scrollLeft = 0): HTMLElement {
  return fakeRow({ scrollLeft, clientWidth: 1920, scrollWidth: 3000, rowRect: { left: 0, right: 1920 } });
}

describe("ShopRowScroll", () => {
  beforeEach(() => {
    frames = [];
    clock = 0;
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
      frames.push(cb);
      return frames.length;
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("treats a card clipped by the right edge as not fully visible", () => {
    const row = fakeRow({
      scrollLeft: 0,
      clientWidth: 1920,
      scrollWidth: 2200,
      rowRect: { left: 0, right: 1920 },
    });
    expect(scroll.isFullyVisible(row, fakeCard(1760, 2160))).toBe(false);
    expect(scroll.isFullyVisible(row, fakeCard(80, 480))).toBe(true);
  });

  it("reports a right peek when more cards sit past the clip", () => {
    const row = fakeRow({
      scrollLeft: 0,
      clientWidth: 1920,
      scrollWidth: 2200,
      rowRect: { left: 0, right: 1920 },
    });
    expect(scroll.peek(row)).toEqual({ start: false, end: true });
    row.scrollLeft = 280;
    expect(scroll.peek(row)).toEqual({ start: true, end: false });
  });

  it("glides a wheel notch smoothly instead of jumping", () => {
    const row = longRow();
    scroll.wheel(row, new WheelEvent("wheel", { deltaY: 100 }));
    runFrames(1);
    expect(row.scrollLeft).toBeGreaterThan(0);
    expect(row.scrollLeft).toBeLessThan(200);
    runFrames();
    expect(row.scrollLeft).toBe(200);
  });

  it("adds a notch made during a glide to where it is heading", () => {
    const row = longRow();
    scroll.nudge(row, 300);
    runFrames(3);
    scroll.nudge(row, 300);
    runFrames();
    expect(row.scrollLeft).toBe(600);
  });

  it("eases back from where it is when the direction reverses mid-glide", () => {
    const row = longRow();
    scroll.nudge(row, 600);
    runFrames(3);
    const turnedAt = row.scrollLeft;
    scroll.nudge(row, -600);
    runFrames(1);
    expect(row.scrollLeft).toBeLessThanOrEqual(turnedAt);
    runFrames();
    expect(row.scrollLeft).toBe(0);
  });

  it("clamps the glide to the row's ends", () => {
    const row = longRow();
    scroll.nudge(row, 5000);
    runFrames();
    expect(row.scrollLeft).toBe(1080);
    scroll.nudge(row, -9000);
    runFrames();
    expect(row.scrollLeft).toBe(0);
  });

  it("pages one card stride for the arrow keys", () => {
    const row = longRow();
    const track = document.createElement("div");
    const first = document.createElement("button");
    Object.defineProperty(first, "offsetWidth", { value: 400 });
    track.append(first);
    row.append(track);
    vi.spyOn(window, "getComputedStyle").mockReturnValue({ gap: "28px", columnGap: "28px" } as CSSStyleDeclaration);
    scroll.page(row, 1);
    runFrames();
    expect(row.scrollLeft).toBe(428);
  });

  it("glides a clipped card fully into view on a scaled stage", () => {
    const row = fakeRow({
      scrollLeft: 0,
      clientWidth: 1920,
      scrollWidth: 3000,
      rowRect: { left: 0, right: 960 },
    });
    scroll.reveal(row, fakeCard(880, 1080));
    runFrames();
    expect(row.scrollLeft).toBe(320);
  });

  it("hands control back when a swipe moves the row mid-glide", () => {
    const row = longRow();
    scroll.nudge(row, 600);
    runFrames(2);
    row.scrollLeft = 900;
    runFrames();
    expect(row.scrollLeft).toBe(900);
  });
});
