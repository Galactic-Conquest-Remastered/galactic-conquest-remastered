// Saved Video choice: whether the close-up map planet gets the sharp bake.

export const DEFAULT_HIGH_FIDELITY_PLANETS = true;

const STORAGE_KEY = "gc.highFidelityPlanets";
const listeners = new Set<() => void>();
let current = readSetting();

// Reads the saved choice; anything missing or unreadable stays on.
function readSetting(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== "false";
  } catch {
    return DEFAULT_HIGH_FIDELITY_PLANETS;
  }
}

// Current choice.
export function getHighFidelityPlanets(): boolean {
  return current;
}

// Changes and saves the choice.
export function setHighFidelityPlanets(on: boolean): void {
  current = on;
  try {
    localStorage.setItem(STORAGE_KEY, String(on));
  } catch {
    /* storage blocked */
  }
  listeners.forEach((listener) => listener());
}

// Subscribes to changes; returns the unsubscribe.
export function subscribeHighFidelityPlanets(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
