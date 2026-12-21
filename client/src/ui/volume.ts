// Saved 0-100 volume sliders (master, music, sound effects) shared by the audio engines and Settings.
export type VolumeSetting = {
  readonly defaultValue: number;
  get(): number;
  set(value: number): void;
  subscribe(listener: () => void): () => void;
};

// One saved slider with its change listeners.
function volumeSetting(storageKey: string, defaultValue: number): VolumeSetting {
  const listeners = new Set<() => void>();
  let value = readVolume(storageKey, defaultValue);
  return {
    defaultValue,
    get: () => value,
    set(next) {
      value = Math.min(100, Math.max(0, Math.round(next)));
      try {
        localStorage.setItem(storageKey, String(value));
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

// Reads a saved 0-100 volume.
function readVolume(storageKey: string, defaultValue: number): number {
  try {
    const raw = localStorage.getItem(storageKey);
    const saved = raw == null ? NaN : Number(raw);
    return Number.isFinite(saved) ? Math.min(100, Math.max(0, saved)) : defaultValue;
  } catch {
    return defaultValue;
  }
}

export const masterVolume = volumeSetting("gc.masterVolume", 100);
export const musicVolume = volumeSetting("gc.musicVolume", 100);
export const effectsVolume = volumeSetting("gc.effectsVolume", 100);

// Output gain of one channel under the master slider, squared for an even perceived ramp.
export function channelGain(channel: VolumeSetting): number {
  const level = (channel.get() / 100) * (masterVolume.get() / 100);
  return level * level;
}
