// Top bar shown while the lobby counts down to launch, then while Battlefront launches (BF II matchmaking bar).
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { playClickSound, playHoverSound } from "./sounds";
import "./MatchStartBar.css";

const DOTS = 24;
/** Breadcrumb rows of the menus the bar can appear over. */
const CRUMB_SELECTOR = ".cs-crumb, .hs-crumb, .lb-crumb, .rm-crumb";
/** Space between the crumb's right hairline and the status text. */
const CRUMB_GAP = 28;
/** The ring is the tallest part of the cluster. */
const CLUSTER_HALF_HEIGHT = 32;

type Anchor = { left: number; top: number };

// Sums layout offsets up to the stage, so CSS transforms (scale, enter fades) do not skew the result.
function stageOffset(el: HTMLElement | null, stage: HTMLElement): { left: number; top: number } {
  let left = 0;
  let top = 0;
  let node: HTMLElement | null = el;
  while (node && node !== stage) {
    left += node.offsetLeft;
    top += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return { left, top };
}

// Places the bar just right of the screen's breadcrumb, centered on it; null when no crumb is shown.
function useCrumbAnchor(barRef: RefObject<HTMLDivElement | null>): Anchor | null {
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  useLayoutEffect(() => {
    const bar = barRef.current;
    const stage = bar?.closest<HTMLElement>(".stage-scaler");
    if (!bar || !stage) return;
    let observed: HTMLElement | null = null;
    const sizes = new ResizeObserver(() => measure());
    // Re-reads the crumb position; follows crumb text and screen changes.
    function measure() {
      const crumb = stage!.querySelector<HTMLElement>(CRUMB_SELECTOR);
      if (crumb !== observed) {
        if (observed) sizes.unobserve(observed);
        if (crumb) sizes.observe(crumb);
        observed = crumb;
      }
      if (!crumb) {
        setAnchor(null);
        return;
      }
      const base = stageOffset(bar!.offsetParent as HTMLElement | null, stage!);
      const at = stageOffset(crumb, stage!);
      const next = {
        left: at.left + crumb.offsetWidth + CRUMB_GAP - base.left,
        top: at.top + crumb.offsetHeight / 2 - CLUSTER_HALF_HEIGHT - base.top,
      };
      setAnchor((prev) => (prev && prev.left === next.left && prev.top === next.top ? prev : next));
    }
    measure();
    const tree = new MutationObserver(() => measure());
    tree.observe(stage, { childList: true, subtree: true });
    return () => {
      sizes.disconnect();
      tree.disconnect();
    };
  }, [barRef]);
  return anchor;
}

type MatchStartBarProps = {
  // Null shows the ring without a number (launching).
  secondsLeft: number | null;
  message: string;
  showCancel?: boolean;
  onCancel?: () => void;
};

// Renders status text, a dotted ring with the countdown inside, and optional host cancel.
export function MatchStartBar({ secondsLeft, message, showCancel = false, onCancel }: MatchStartBarProps) {
  const barRef = useRef<HTMLDivElement>(null);
  const anchor = useCrumbAnchor(barRef);
  return (
    <div
      ref={barRef}
      className={`ms-bar${anchor ? " ms-bar--crumb" : ""} menu-enter-fade`}
      style={anchor ? { left: anchor.left, top: anchor.top } : undefined}
      role="status"
      aria-live="polite"
    >
      <div className="ms-cluster">
        <span className="ms-msg">{message}</span>
        <div className="ms-ring">
          {Array.from({ length: DOTS }, (_, i) => (
            <i key={i} className="ms-dot" style={{ ["--i" as string]: i }} aria-hidden="true" />
          ))}
          {secondsLeft !== null && <span className="ms-num">{String(secondsLeft).padStart(2, "0")}</span>}
        </div>
        {showCancel && onCancel && (
          <button
            type="button"
            className="ms-cancel"
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              onCancel();
            }}
          >
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}
