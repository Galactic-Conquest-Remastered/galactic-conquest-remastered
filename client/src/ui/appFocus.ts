// App-window focus as one shared store: true while the window is visible and focused (not behind the BF2 game).
import { useSyncExternalStore } from "react";

let focused = readFocused();
let started = false;
const listeners = new Set<(focused: boolean) => void>();

/** DOM view of focus: visible tab and focused document. */
function readFocused(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState === "visible" && document.hasFocus();
}

/** Stores a new focus value and notifies listeners when it changed. */
function setFocused(next: boolean): void {
  if (next === focused) return;
  focused = next;
  for (const listener of listeners) listener(focused);
}

/** Installs the DOM focus listeners plus the Tauri window focus event (when running in Tauri), once. */
function start(): void {
  if (started || typeof window === "undefined") return;
  started = true;
  const sync = () => setFocused(readFocused());
  window.addEventListener("focus", sync);
  window.addEventListener("blur", sync);
  document.addEventListener("visibilitychange", sync);
  sync();
  void import("@tauri-apps/api/window")
    .then(({ getCurrentWindow }) =>
      getCurrentWindow().onFocusChanged(({ payload }) => setFocused(payload && document.visibilityState === "visible")),
    )
    .catch(() => {
      /* not running in Tauri */
    });
}

/** Current focus value. */
export function isAppFocused(): boolean {
  start();
  return focused;
}

/** Calls `listener` on every focus change; returns the unsubscribe. */
export function subscribeAppFocus(listener: (focused: boolean) => void): () => void {
  start();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** React view of app focus. */
export function useAppFocused(): boolean {
  return useSyncExternalStore(subscribeAppFocus, isAppFocused, () => true);
}
