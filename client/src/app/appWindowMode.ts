// Saved window mode of our own app window (Windowed, Borderless, Fullscreen) and applying it through Tauri.
export type WindowMode = "windowed" | "borderless" | "fullscreen";

export const WINDOW_MODES: readonly WindowMode[] = ["windowed", "borderless", "fullscreen"];
export const DEFAULT_WINDOW_MODE: WindowMode = "windowed";

const STORAGE_KEY = "gc.windowMode";
const listeners = new Set<() => void>();
let current = readWindowMode();
let applied: WindowMode = DEFAULT_WINDOW_MODE;

// Reads the saved mode; anything missing or unknown is Windowed.
function readWindowMode(): WindowMode {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return WINDOW_MODES.find((mode) => mode === saved) ?? DEFAULT_WINDOW_MODE;
  } catch {
    return DEFAULT_WINDOW_MODE;
  }
}

// Current saved mode.
export function getWindowMode(): WindowMode {
  return current;
}

// Saves a mode, applies it to the window, and notifies subscribers.
export function setWindowMode(mode: WindowMode): void {
  current = mode;
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    /* storage blocked */
  }
  listeners.forEach((listener) => listener());
  void applyWindowMode();
}

// Subscribes to changes; returns the unsubscribe.
export function subscribeWindowMode(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Puts the main window into the saved mode; a no-op outside Tauri (plain browser dev).
export async function applyWindowMode(): Promise<void> {
  const target = current;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const window = getCurrentWindow();
    if (target === "fullscreen") {
      await window.setFullscreen(true);
    } else {
      await window.setFullscreen(false);
      await window.setDecorations(target === "windowed");
      if (target === "borderless") await window.maximize();
      else if (applied !== "windowed") await window.unmaximize();
    }
    applied = target;
  } catch {
    /* not running in Tauri */
  }
}
