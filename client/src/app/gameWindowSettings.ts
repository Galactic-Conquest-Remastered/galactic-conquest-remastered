// Saved choices for moving the Battlefront II window by itself around battles.
export type GameWindowSettings = {
  /** Bring Battlefront II forward when a battle starts. */
  autoMaximize: boolean;
  /** Minimize Battlefront II and return to our window when a battle ends. */
  autoMinimize: boolean;
};

export const DEFAULT_GAME_WINDOW_SETTINGS: GameWindowSettings = { autoMaximize: true, autoMinimize: true };

const STORAGE_KEY = "gc.gameWindow";
const listeners = new Set<() => void>();
let current = readSettings();

// Reads the saved choices; anything missing or unreadable stays on.
function readSettings(): GameWindowSettings {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") as Partial<GameWindowSettings> | null;
    return { autoMaximize: saved?.autoMaximize !== false, autoMinimize: saved?.autoMinimize !== false };
  } catch {
    return DEFAULT_GAME_WINDOW_SETTINGS;
  }
}

// Current choices.
export function getGameWindowSettings(): GameWindowSettings {
  return current;
}

// Changes and saves some of the choices.
export function setGameWindowSettings(patch: Partial<GameWindowSettings>): void {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(current));
  } catch {
    /* storage blocked */
  }
  listeners.forEach((listener) => listener());
}

// Subscribes to changes; returns the unsubscribe.
export function subscribeGameWindowSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
