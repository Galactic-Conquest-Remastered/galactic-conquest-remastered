// Horizontal shop-row paging: snap stride, peek detection, and clipped-card reveal.

const SLOP = 12;

export type ShopRowPeek = { start: boolean; end: boolean };

// Geometry and paging for the shop card row.
export class ShopRowScroll {
  static readonly instance = new ShopRowScroll();
  /** Where each row's current smooth glide will stop, until it settles. */
  private readonly targets = new WeakMap<HTMLElement, number>();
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

  // Pages one card stride from where the row is heading, so quick notches add up instead of restarting mid-glide.
  page(row: HTMLElement, dir: -1 | 1): void {
    this.step(row, dir);
  }

  // Forgets the heading once a glide ends, so the next page starts from where the row came to rest.
  settle(row: HTMLElement): void {
    this.targets.delete(row);
  }

  // Glides `cards` strides, clamped to the row's ends. Snap points sit on whole strides.
  // Same direction as the glide in flight: counts from its heading. Opposite direction: turns around from where the row is now.
  private step(row: HTMLElement, cards: number): void {
    const stride = this.stride(row);
    const max = Math.max(0, row.scrollWidth - row.clientWidth);
    const heading = this.targets.get(row);
    const now = row.scrollLeft;
    const reversing = heading !== undefined && Math.sign(cards) !== Math.sign(heading - now);
    const from = heading !== undefined && !reversing ? heading : now;
    const next = Math.min(max, Math.max(0, this.snapFrom(from, cards, stride)));
    // Compare with the glide's destination, so a reverse before the row has moved still cancels the glide.
    if (Math.abs(next - (heading ?? now)) < 1) return;
    this.targets.set(row, next);
    row.scrollTo({ left: next, behavior: "smooth" });
  }

  // The snap point `cards` strides from `from`; between snap points, the next one in that direction is the first step.
  private snapFrom(from: number, cards: number, stride: number): number {
    const dir = Math.sign(cards);
    const first = (dir > 0 ? Math.ceil(from / stride - 0.01) : Math.floor(from / stride + 0.01)) * stride;
    const firstStep = Math.abs(first - from) < 1 ? first + dir * stride : first;
    return firstStep + (cards - dir) * stride;
  }

  // Viewport px per CSS px; StageViewport scales the 1920 stage down.
  private stageScale(row: HTMLElement): number {
    const width = row.getBoundingClientRect().width;
    return width > 0 ? width / row.clientWidth : 1;
  }

  // Pages toward a clipped card so snap lands on a stride, not a half step.
  reveal(row: HTMLElement, card: HTMLElement): void {
    const rr = row.getBoundingClientRect();
    const cr = card.getBoundingClientRect();
    const scale = this.stageScale(row);
    const stride = this.stride(row);
    if (cr.right > rr.right + SLOP) {
      const overflow = (cr.right - rr.right) / scale + 80;
      this.step(row, Math.max(1, Math.ceil(overflow / stride)));
      return;
    }
    if (cr.left < rr.left - SLOP) {
      const overflow = (rr.left - cr.left) / scale + 80;
      this.step(row, -Math.max(1, Math.ceil(overflow / stride)));
    }
  }

  // Which edges still hide cards.
  peek(row: HTMLElement): ShopRowPeek {
    return {
      start: row.scrollLeft > SLOP,
      end: row.scrollLeft + row.clientWidth < row.scrollWidth - SLOP,
    };
  }
}
