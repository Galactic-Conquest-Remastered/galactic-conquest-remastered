// Keeps the shell told which mods this PC loads, so a battle it hosts keeps this player's client-side mods.
import type { ModIdentity } from "./types.js";

/** Something that calls back when its value changes. */
export type ChangeSource = (listener: () => void) => () => void;

/**
 * Sends `read()` now and again whenever a source changes it; `send` is not called for an unchanged list.
 * Returns the function that stops listening.
 */
export function syncOwnMods(
  sources: readonly ChangeSource[],
  read: () => ModIdentity[],
  send: (mods: ModIdentity[]) => void,
): () => void {
  let sent: string | null = null;
  const push = () => {
    const mods = read();
    const key = JSON.stringify(mods);
    if (key === sent) return;
    sent = key;
    send(mods);
  };
  const stops = sources.map((source) => source(push));
  push();
  return () => stops.forEach((stop) => stop());
}
