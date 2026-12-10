// Saved Video choice for how the galaxy backdrop draws its core; a test flag while the core look is being chosen.

/** plain: soft core glow. detailed: star crowd, core dust, mottled glow, white-gold nucleus. stars: plain glow plus the star crowd up close. */
export type GalaxyStyle = "plain" | "detailed" | "stars";

const STORAGE_KEY = "gc.galaxyStyle";
// The on/off setting this replaced; "false" there still means plain.
const LEGACY_KEY = "gc.highDefGalaxy";
const STYLES: readonly GalaxyStyle[] = ["plain", "detailed", "stars"];

// Reads the saved style; an unknown or missing value falls back to the old toggle, then the default.
function readStyle(fallback: GalaxyStyle): GalaxyStyle {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (STYLES.includes(saved as GalaxyStyle)) return saved as GalaxyStyle;
    return localStorage.getItem(LEGACY_KEY) === "false" ? "plain" : fallback;
  } catch {
    return fallback;
  }
}

/** Saved galaxy core style with change listeners. */
export const galaxyStyle = (() => {
  const defaultValue: GalaxyStyle = "detailed";
  const listeners = new Set<() => void>();
  let value = readStyle(defaultValue);
  return {
    defaultValue,
    get: (): GalaxyStyle => value,
    set(next: GalaxyStyle): void {
      value = next;
      try {
        localStorage.setItem(STORAGE_KEY, next);
      } catch {
        /* storage blocked */
      }
      listeners.forEach((listener) => listener());
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
})();
