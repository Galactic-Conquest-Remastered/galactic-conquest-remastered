// Horizontal shop-row scrolling: an eased glide toward a target, peek detection, and clipped-card reveal.

const SLOP = 12;
/** Wheel pixels to row pixels; a 100-unit notch moves the row 200px, about half a card. */
const WHEEL_GAIN = 2;
/** Glide time constant in ms: the row closes ~63% of the gap to its target every TAU. */
const TAU = 90;
/** How far the row may sit from its target before the glide stops, in CSS px. */
const REST = 0.5;

export type ShopRowPeek = { start: boolean; end: boolean };

/** A row's glide in flight: where it is heading and where it was last put. */
type Glide = { target: number; pos: number; last: number };

// Geometry and smooth scrolling for the shop card row.
export class ShopRowScroll {
  static readonly instance = new ShopRowScroll();
  private readonly glides = new WeakMap<HTMLElement, Glide>();
  private constructor() {}

  // Card width plus track gap, falling back to the 400×28 layout.
  stride(row: HTMLElement): number {
    const track = row.firstElementChild as HTMLElement | null;
    const first = track?.firstElementChild as HTMLElement | null;
    const gap = track ? parseFloat(getComputedStyle(track).columnGap || getComputedStyle(track).gap) : NaN;
    const width = first?.offsetWidth ?? 400;
    return width + (Number.isFinite(gap) ? gap : 28);
  }

  // True when the card sits fully inside the row clip.
  isFullyVisible(row: HTMLElement, card: HTMLElement): boolean {
    const rr = row.getBoundingClientRect();
    const cr = card.getBoundingClientRect();
    return cr.left >= rr.left - SLOP && cr.right <= rr.right + SLOP;
  }

  // Turns one wheel event into a glide; lines and pages are converted to pixels first.
  wheel(row: HTMLElement, event: WheelEvent): void {
    const unit = event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? row.clientWidth : 1;
    this.nudge(row, event.deltaY * unit * WHEEL_GAIN);
  }

  // Moves the glide's target by `px`; a nudge during a glide adds to where it is heading.
  nudge(row: HTMLElement, px: number): void {
    this.glideTo(row, this.targetOf(row) + px);
  }

  // Moves the glide's target one card stride (arrow keys).
  page(row: HTMLElement, dir: -1 | 1): void {
    this.nudge(row, dir * this.stride(row));
  }

  // Glides a clipped card fully into view with the track's 80px margin.
  reveal(row: HTMLElement, card: HTMLElement): void {
    const rr = row.getBoundingClientRect();
    const cr = card.getBoundingClientRect();
    const scale = this.stageScale(row);
    if (cr.right > rr.right + SLOP) {
      this.nudge(row, (cr.right - rr.right) / scale + 80);
      return;
    }
    if (cr.left < rr.left - SLOP) {
      this.nudge(row, -((rr.left - cr.left) / scale + 80));
    }
  }

  // Which edges still hide cards.
  peek(row: HTMLElement): ShopRowPeek {
    return {
      start: row.scrollLeft > SLOP,
      end: row.scrollLeft + row.clientWidth < row.scrollWidth - SLOP,
    };
  }

  // Where the row is heading: the glide's target, or where it sits when no glide runs.
  private targetOf(row: HTMLElement): number {
    return this.glides.get(row)?.target ?? row.scrollLeft;
  }

  // Sets the target (clamped to the row's ends) and starts the frame loop if none runs.
  private glideTo(row: HTMLElement, to: number): void {
    const target = Math.min(Math.max(0, row.scrollWidth - row.clientWidth), Math.max(0, to));
    const running = this.glides.get(row);
    if (running) {
      running.target = target;
      return;
    }
    if (Math.abs(target - row.scrollLeft) < REST) return;
    const glide: Glide = { target, pos: row.scrollLeft, last: row.scrollLeft };
    this.glides.set(row, glide);
    let prev: number | undefined;
    const tick = (now: number) => {
      // A swipe or drag moved the row under us, or it left the page: hand control back.
      if (!row.isConnected || Math.abs(row.scrollLeft - glide.last) > 2) {
        this.glides.delete(row);
        return;
      }
      const dt = prev === undefined ? 16 : Math.min(64, now - prev);
      prev = now;
      glide.pos += (glide.target - glide.pos) * (1 - Math.exp(-dt / TAU));
      if (Math.abs(glide.target - glide.pos) < REST) glide.pos = glide.target;
      row.scrollLeft = glide.pos;
      glide.last = row.scrollLeft;
      if (glide.pos === glide.target) {
        this.glides.delete(row);
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // Viewport px per CSS px; StageViewport scales the 1920 stage down.
  private stageScale(row: HTMLElement): number {
    const width = row.getBoundingClientRect().width;
    return width > 0 ? width / row.clientWidth : 1;
  }
}
