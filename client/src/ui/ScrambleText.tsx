import { useEffect, useState } from "react";

type ScrambleTextProps = {
  text: string;
  className?: string;
  delayMs?: number;
  as?: "span" | "h2" | "p" | "div";
};

const GLYPHS = "ABCDEFGHJKLMNPQRSTUVWXYZ";
// Per-slot state: 0 hidden, 1 garbage glyph, 2 final letter.
type Slots = number[];

// Fills each character into its final place in random order; layout never changes.
export function ScrambleText({ text, className, delayMs = 0, as: Tag = "span" }: ScrambleTextProps) {
  const [slots, setSlots] = useState<Slots>(() => initial(text, 0));
  const [glyphs, setGlyphs] = useState<string[]>(() => [...text].map(glyphFor));

  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduce) {
      setSlots(initial(text, 2));
      return;
    }
    setSlots(initial(text, 0));
    setGlyphs([...text].map(glyphFor));
    const pending = [...text].map((_, i) => i).filter((i) => text[i] !== " ");
    for (let i = pending.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const a = pending[i]!;
      pending[i] = pending[j]!;
      pending[j] = a;
    }
    // About 480ms total: each 30ms tick settles the last batch and garbles the next one.
    const batch = Math.max(1, Math.ceil(pending.length / 16));
    const state = initial(text, 0);
    let n = 0;
    let flashing: number[] = [];
    let tick = 0;
    const start = window.setTimeout(() => {
      tick = window.setInterval(() => {
        for (const i of flashing) state[i] = 2;
        flashing = pending.slice(n, n + batch);
        n += batch;
        for (const i of flashing) state[i] = 1;
        setSlots([...state]);
        if (flashing.length === 0) window.clearInterval(tick);
      }, 30);
    }, delayMs);
    return () => {
      window.clearTimeout(start);
      window.clearInterval(tick);
    };
  }, [text, delayMs]);

  return (
    <Tag className={className} aria-label={text}>
      {[...text].map((ch, i) =>
        ch === " " ? (
          " "
        ) : (
          <span key={i} aria-hidden="true" style={{ position: "relative" }}>
            <span style={{ opacity: slots[i] === 2 ? 1 : 0 }}>{ch}</span>
            {slots[i] === 1 ? (
              <span style={{ position: "absolute", left: 0, top: 0 }}>{glyphs[i]}</span>
            ) : null}
          </span>
        ),
      )}
    </Tag>
  );
}

// Every non-space slot starts at `value`; spaces stay final.
function initial(text: string, value: number): Slots {
  return [...text].map((ch) => (ch === " " ? 2 : value));
}

// One random glyph matching the slot's case.
function glyphFor(ch: string): string {
  const glyph = GLYPHS[Math.floor(Math.random() * GLYPHS.length)]!;
  return /[a-z]/.test(ch) ? glyph.toLowerCase() : glyph;
}
