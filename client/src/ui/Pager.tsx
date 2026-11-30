// Page controls for a paged grid: previous, first, current three, last, next.
import { playClickSound, playHoverSound } from "./sounds.js";
import "./Pager.css";

type PagerProps = {
  page: number;
  pageCount: number;
  onPage: (page: number) => void;
};

// 1 … current-1 current current+1 … last. No ellipsis when that would hide a single page.
export function pageWindow(page: number, pageCount: number): (number | "gap")[] {
  const last = Math.max(1, pageCount);
  const current = Math.min(Math.max(1, page), last);
  if (last <= 7) return Array.from({ length: last }, (_, i) => i + 1);

  let lo = current - 1;
  let hi = current + 1;
  if (lo < 1) {
    hi += 1 - lo;
    lo = 1;
  }
  if (hi > last) {
    lo -= hi - last;
    hi = last;
  }
  lo = Math.max(1, lo);
  hi = Math.min(last, hi);
  if (lo <= 3) lo = 1;
  if (hi >= last - 2) hi = last;

  const out: (number | "gap")[] = [];
  if (lo > 1) {
    out.push(1);
    if (lo > 2) out.push("gap");
  }
  for (let n = lo; n <= hi; n++) out.push(n);
  if (hi < last) {
    if (hi < last - 1) out.push("gap");
    out.push(last);
  }
  return out;
}

// Renders nothing when there is only one page.
export function Pager({ page, pageCount, onPage }: PagerProps) {
  if (pageCount <= 1) return null;

  // Jumps to a page and plays the click.
  function go(next: number) {
    if (next < 1 || next > pageCount || next === page) return;
    playClickSound("soft");
    onPage(next);
  }

  return (
    <nav className="pager" aria-label="Pages">
      <button type="button" className="pager-btn" disabled={page <= 1} onMouseEnter={playHoverSound} onClick={() => go(page - 1)}>
        ‹ Prev
      </button>
      {pageWindow(page, pageCount).map((entry, i) =>
        entry === "gap" ? (
          <span key={`gap-${i}`} className="pager-gap">
            …
          </span>
        ) : (
          <button
            key={entry}
            type="button"
            className={`pager-btn${entry === page ? " is-on" : ""}`}
            aria-current={entry === page ? "page" : undefined}
            onMouseEnter={playHoverSound}
            onClick={() => go(entry)}
          >
            {entry}
          </button>
        ),
      )}
      <button type="button" className="pager-btn" disabled={page >= pageCount} onMouseEnter={playHoverSound} onClick={() => go(page + 1)}>
        Next ›
      </button>
    </nav>
  );
}
