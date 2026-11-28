// Tracks whether a container element currently holds any child elements.
import { useEffect, useState, type RefObject } from "react";

/** True while the referenced element has at least one child element; follows mounts and unmounts. */
export function useHasChildren(ref: RefObject<HTMLElement | null>): boolean {
  const [filled, setFilled] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const sync = () => setFilled(el.childElementCount > 0);
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(el, { childList: true });
    return () => observer.disconnect();
  }, [ref]);
  return filled;
}
