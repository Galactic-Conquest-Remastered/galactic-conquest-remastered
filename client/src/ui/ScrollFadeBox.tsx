// Scrollable container that applies a bottom fade mask when more content lies below.
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";

type ScrollFadeBoxProps = {
  className?: string;
  children: ReactNode;
};

// Tracks vertical overflow below the viewport edge so overflowing lists fade cleanly.
export function ScrollFadeBox({ className = "", children }: ScrollFadeBoxProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [fadeBottom, setFadeBottom] = useState(false);

  const update = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    setFadeBottom(el.scrollHeight - el.scrollTop - el.clientHeight > 2);
  }, []);

  useLayoutEffect(() => {
    update();
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    for (const child of el.children) ro.observe(child);
    return () => ro.disconnect();
  }, [update, children]);

  return (
    <div
      ref={ref}
      className={`${className}${fadeBottom ? " has-scroll-fade" : ""}`.trim()}
      onScroll={update}
    >
      {children}
    </div>
  );
}
