// Overlapping pane swap: hub tab slide, or stack Back (fade out + scale in).
import { useEffect, useRef, useState, type ReactNode } from "react";
import "./menuMotion.css";

export const PANE_SLIDE_MS = 320;
export const PANE_BACK_MS = 520;

export type PaneMode = "tabs" | "stack";

type Leaving<T extends string> = { pane: T; dir: 1 | -1; kind: "slide" | "back" };

export type PaneAxis = "x" | "y";

type PaneTransitProps<T extends string> = {
  pane: T;
  /** Order along the active axis; a later index advances right (x) or down (y). */
  order: readonly T[];
  /** tabs = peer slide both ways; stack = forward slide, Back scale-in. */
  mode: PaneMode;
  /** Motion axis for tab slides: horizontal (default) or vertical. */
  axis?: PaneAxis;
  children: (id: T) => ReactNode;
};

// True when the user asked for no motion.
function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

// Holds the outgoing pane until its animation finishes.
export function PaneTransit<T extends string>({ pane, order, mode, axis = "x", children }: PaneTransitProps<T>) {
  const orderRef = useRef(order);
  orderRef.current = order;
  const [visible, setVisible] = useState(pane);
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const [leaving, setLeaving] = useState<Leaving<T> | null>(null);

  useEffect(() => {
    const current = visibleRef.current;
    if (pane === current) return;
    if (reducedMotion()) {
      setLeaving(null);
      setVisible(pane);
      return;
    }
    const from = orderRef.current.indexOf(current);
    const to = orderRef.current.indexOf(pane);
    const dir: 1 | -1 = to >= from ? 1 : -1;
    // Stack forward is the card burst's job; only Back animates here.
    if (mode === "stack" && dir === 1) {
      setLeaving(null);
      setVisible(pane);
      return;
    }
    const kind = mode === "stack" && dir === -1 ? "back" : "slide";
    setLeaving({ pane: current, dir, kind });
    setVisible(pane);
    const ms = kind === "back" ? PANE_BACK_MS : PANE_SLIDE_MS;
    const id = window.setTimeout(() => setLeaving(null), ms);
    return () => window.clearTimeout(id);
  }, [pane, mode]);

  const dir = leaving?.dir ?? 1;

  return (
    <div className="menu-pane-stage">
      {leaving ? (
        <div className={paneClass("out", leaving.dir, leaving.kind, axis)}>{children(leaving.pane)}</div>
      ) : null}
      <div className={paneClass(leaving ? "in" : "static", dir, leaving?.kind ?? "slide", axis)}>{children(visible)}</div>
    </div>
  );
}

// Hub-matching class set for one pane's motion along the configured axis.
function paneClass(
  motion: "in" | "out" | "static",
  dir: 1 | -1,
  kind: "slide" | "back",
  axis: PaneAxis,
): string {
  if (motion === "static") return "menu-pane";
  if (kind === "back") {
    return motion === "out" ? "menu-pane menu-pane--out menu-pane--back-out" : "menu-pane menu-pane--in menu-pane--back-in";
  }
  const move =
    axis === "y"
      ? motion === "out"
        ? dir === 1
          ? "up"
          : "down"
        : dir === 1
          ? "down"
          : "up"
      : motion === "out"
        ? dir === 1
          ? "left"
          : "right"
        : dir === 1
          ? "right"
          : "left";
  return `menu-pane menu-pane--${motion} menu-pane--${move}`;
}
