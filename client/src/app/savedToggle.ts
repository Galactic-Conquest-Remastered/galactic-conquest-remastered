// Saved on/off choice in localStorage with change listeners, for the Settings screen's toggles.

export type SavedToggle = {
  readonly defaultValue: boolean;
  get(): boolean;
  set(on: boolean): void;
  subscribe(listener: () => void): () => void;
};

// One saved toggle; a missing or unreadable value stays at the default.
export function savedToggle(storageKey: string, defaultValue: boolean): SavedToggle {
  const listeners = new Set<() => void>();
  let value = readToggle(storageKey, defaultValue);
  return {
    defaultValue,
    get: () => value,
    set(on) {
      value = on;
      try {
        localStorage.setItem(storageKey, String(on));
      } catch {
        /* storage blocked */
      }
      listeners.forEach((listener) => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

// Reads a saved toggle: only the opposite of the default, written out, changes it.
function readToggle(storageKey: string, defaultValue: boolean): boolean {
  try {
    return localStorage.getItem(storageKey) === String(!defaultValue) ? !defaultValue : defaultValue;
  } catch {
    return defaultValue;
  }
}
