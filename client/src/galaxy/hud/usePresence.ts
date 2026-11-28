// Keeps removed notices mounted long enough to play their slide-out.
import { useEffect, useLayoutEffect, useRef, useState } from "react";

/** How long a notice stays mounted after removal: the 320 ms slide-out in the notice CSS plus slack for a late first frame. */
export const NOTICE_EXIT_MS = 400;

/** One rendered entry: a live item, or a removed one still sliding out. */
export type Presence<T> = { key: string; item: T; leaving: boolean };

type Leaving<T> = { key: string; item: T; index: number; until: number };

/** The live items plus recently removed ones flagged `leaving`, each kept at its old place until `exitMs` passes. */
export function usePresence<T>(items: readonly T[], keyOf: (item: T) => string, exitMs = NOTICE_EXIT_MS): Presence<T>[] {
  const keys = items.map(keyOf);
  const signature = keys.join("\u0000");
  const [seenSignature, setSeenSignature] = useState(signature);
  const [leaving, setLeaving] = useState<Leaving<T>[]>([]);
  const committedRef = useRef<Array<{ key: string; item: T }>>([]);

  // Derived during render, so a removed item keeps its DOM node and can transition out.
  if (signature !== seenSignature) {
    setSeenSignature(signature);
    const live = new Set(keys);
    const until = Date.now() + exitMs;
    const removed = committedRef.current
      .map((entry, index) => ({ ...entry, index, until }))
      .filter((entry) => !live.has(entry.key));
    setLeaving((current) => [
      ...current.filter((entry) => !live.has(entry.key) && !removed.some((gone) => gone.key === entry.key)),
      ...removed,
    ]);
  }

  // Remembers the last committed items, which become the leaving copies when removed.
  useLayoutEffect(() => {
    committedRef.current = items.map((item, index) => ({ key: keys[index]!, item }));
  });

  // Unmounts each leaving entry once its slide-out has finished.
  useEffect(() => {
    if (leaving.length === 0) return;
    const next = Math.min(...leaving.map((entry) => entry.until));
    const id = window.setTimeout(() => {
      const now = Date.now();
      setLeaving((current) => current.filter((entry) => entry.until > now));
    }, Math.max(16, next - Date.now()));
    return () => window.clearTimeout(id);
  }, [leaving]);

  const live = new Set(keys);
  const out: Presence<T>[] = items.map((item, index) => ({ key: keys[index]!, item, leaving: false }));
  for (const entry of [...leaving].sort((a, b) => a.index - b.index)) {
    if (live.has(entry.key)) continue;
    out.splice(Math.min(entry.index, out.length), 0, { key: entry.key, item: entry.item, leaving: true });
  }
  return out;
}
