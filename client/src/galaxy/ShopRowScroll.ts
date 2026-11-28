// Horizontal shop-row paging: snap stride, peek detection, and clipped-card reveal.

const SLOP = 12;

export type ShopRowPeek = { start: boolean; end: boolean };

// Geometry and paging for the shop card row.
export class ShopRowScroll {
  static readonly instance = new ShopRowScroll();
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

  // Whether the row can still move in `dir` (−1 left, +1 right).
  canPage(row: HTMLElement, dir: -1 | 1): boolean {
    if (dir < 0) return row.scrollLeft > SLOP;
    return row.scrollLeft + row.clientWidth < row.scrollWidth - SLOP;
  }

  // Scrolls one card stride. Snap CSS settles the rest.
  page(row: HTMLElement, dir: -1 | 1): void {
    if (!this.canPage(row, dir)) return;
    row.scrollBy({ left: dir * this.stride(row), behavior: "smooth" });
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
      row.scrollBy({ left: Math.max(1, Math.ceil(overflow / stride)) * stride, behavior: "smooth" });
      return;
    }
    if (cr.left < rr.left - SLOP) {
      const overflow = (rr.left - cr.left) / scale + 80;
      row.scrollBy({ left: -Math.max(1, Math.ceil(overflow / stride)) * stride, behavior: "smooth" });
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
