// Vitest coverage for shop row paging and peek geometry.
import { describe, expect, it, vi } from "vitest";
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
  row.scrollTo = vi.fn() as typeof row.scrollTo;
  return row;
}

function fakeCard(left: number, right: number): HTMLElement {
  const card = document.createElement("button");
  card.getBoundingClientRect = () =>
    ({ left, right, top: 0, bottom: 620, width: right - left, height: 620, x: left, y: 0, toJSON: () => ({}) }) as DOMRect;
  return card;
}

describe("ShopRowScroll", () => {
  it("treats a card clipped by the right edge as not fully visible", () => {
    const row = fakeRow({
      scrollLeft: 0,
      clientWidth: 1920,
      scrollWidth: 2200,
      rowRect: { left: 0, right: 1920 },
    });
    const emperor = fakeCard(1760, 2160);
    expect(scroll.isFullyVisible(row, emperor)).toBe(false);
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

  it("pages right by one stride and stacks a notch made during the glide", () => {
    const row = fakeRow({
      scrollLeft: 0,
      clientWidth: 1920,
      scrollWidth: 3000,
      rowRect: { left: 0, right: 1920 },
    });
    const track = document.createElement("div");
    const first = document.createElement("button");
    Object.defineProperty(first, "offsetWidth", { value: 400 });
    track.append(first);
    row.append(track);
    vi.spyOn(window, "getComputedStyle").mockReturnValue({ gap: "28px", columnGap: "28px" } as CSSStyleDeclaration);

    expect(scroll.stride(row)).toBe(428);
    scroll.page(row, 1);
    expect(row.scrollTo).toHaveBeenLastCalledWith({ left: 428, behavior: "smooth" });
    row.scrollLeft = 150;
    scroll.page(row, 1);
    expect(row.scrollTo).toHaveBeenLastCalledWith({ left: 856, behavior: "smooth" });
  });

  it("turns around from where the row is when a notch reverses mid-glide", () => {
    const row = fakeRow({
      scrollLeft: 0,
      clientWidth: 1920,
      scrollWidth: 3000,
      rowRect: { left: 0, right: 1920 },
    });
    scroll.page(row, 1);
    scroll.page(row, 1);
    expect(row.scrollTo).toHaveBeenLastCalledWith({ left: 856, behavior: "smooth" });
    row.scrollLeft = 300;
    scroll.page(row, -1);
    expect(row.scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: "smooth" });
    scroll.page(row, -1);
    expect(row.scrollTo).toHaveBeenCalledTimes(3);
  });

  it("cancels a glide when a notch reverses before the row has moved", () => {
    const row = fakeRow({
      scrollLeft: 0,
      clientWidth: 1920,
      scrollWidth: 3000,
      rowRect: { left: 0, right: 1920 },
    });
    scroll.page(row, 1);
    scroll.page(row, -1);
    expect(row.scrollTo).toHaveBeenLastCalledWith({ left: 0, behavior: "smooth" });
  });

  it("pages from where the row came to rest once the glide settles", () => {
    const row = fakeRow({
      scrollLeft: 0,
      clientWidth: 1920,
      scrollWidth: 3000,
      rowRect: { left: 0, right: 1920 },
    });
    scroll.page(row, 1);
    row.scrollLeft = 856;
    scroll.settle(row);
    scroll.page(row, -1);
    expect(row.scrollTo).toHaveBeenLastCalledWith({ left: 428, behavior: "smooth" });
  });

  it("reveals a clipped card on a scaled stage, clamped to the row's end", () => {
    const row = fakeRow({
      scrollLeft: 0,
      clientWidth: 1920,
      scrollWidth: 2272,
      rowRect: { left: 0, right: 960 },
    });
    scroll.reveal(row, fakeCard(880, 1080));
    expect(row.scrollTo).toHaveBeenCalledWith({ left: 352, behavior: "smooth" });
  });

  it("does not page past the end", () => {
    const row = fakeRow({
      scrollLeft: 280,
      clientWidth: 1920,
      scrollWidth: 2200,
      rowRect: { left: 0, right: 1920 },
    });
    scroll.page(row, 1);
    expect(row.scrollTo).not.toHaveBeenCalled();
  });
});
