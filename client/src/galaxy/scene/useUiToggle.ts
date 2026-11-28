// Galaxy map key toggles: F1 hides and shows the UI and the cursor (Escape also brings them back so no hidden menu opens).
import { useEffect, useState } from "react";

/** What a key press does to the map UI. */
export type UiKeyAction = "toggle" | "show" | "none";

/** Decides the UI action for a key; `allowed` is false on screens where the UI must stay up. */
export function uiKeyAction(e: Pick<KeyboardEvent, "key" | "repeat">, hidden: boolean, allowed: boolean): UiKeyAction {
  if (e.repeat) return "none";
  if (e.key === "F1") return allowed || hidden ? "toggle" : "none";
  if (e.key === "Escape" && hidden) return "show";
  return "none";
}

/** True while the player hid the map UI with F1; forced back to shown whenever `allowed` turns false. */
export function useUiHidden(allowed: boolean): boolean {
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (!allowed) setHidden(false);
  }, [allowed]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "F1") e.preventDefault();
      const action = uiKeyAction(e, hidden, allowed);
      if (action === "none") return;
      // Capture phase: the Escape that shows the UI must not also open the pause menu.
      e.stopPropagation();
      setHidden(action === "toggle" ? !hidden : false);
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [allowed, hidden]);

  return hidden;
}

/** Root class that hides the mouse cursor over the whole window (see GalaxyOverlayApp.css). */
const HIDDEN_CURSOR_CLASS = "gx-cursor-hidden";

/** Hides the mouse cursor while `hidden`, so F1 leaves a clean view of the map. */
export function useHiddenCursor(hidden: boolean): void {
  useEffect(() => {
    if (!hidden) return;
    const root = document.documentElement;
    root.classList.add(HIDDEN_CURSOR_CLASS);
    return () => root.classList.remove(HIDDEN_CURSOR_CLASS);
  }, [hidden]);
}

/** Flips a boolean on each press of `key` (no repeats) while `allowed`; reads false whenever not allowed. */
export function useKeyToggle(key: string, allowed: boolean): boolean {
  const [on, setOn] = useState(false);

  useEffect(() => {
    if (!allowed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== key) return;
      e.preventDefault();
      if (!e.repeat) setOn((value) => !value);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [allowed, key]);

  return allowed && on;
}
