// The sky around the planet on the planet card: a haze and a starfield of each world's own, kept off the disc.
import { useMemo, type CSSProperties } from "react";
import type { PlanetLook } from "../model/types.js";

// The card art's own size in card pixels; the sky is drawn in the same space.
const WIDTH = 430;
const HEIGHT = 210;
// Disc centre in that space, the same for every look (one camera renders them all).
const CENTRE = { x: 214, y: 192 };
// Disc radius with its atmosphere per look, measured off the card art.
const DISC: Readonly<Record<PlanetLook, number>> = {
  city: 199,
  desert: 203,
  forest: 204,
  gas: 195,
  ice: 200,
  jungle: 204,
  lava: 199,
  ocean: 204,
  rock: 188,
};
const STARS = 110;
const BRIGHT = 4;
const TWINKLING = 12;
const COLOURS = ["#eef3f6", "#eef3f6", "#eef3f6", "#bcd4ff", "#ffe2bd"] as const;

/** A repeatable 0..1 sequence from a planet id. */
function randomFrom(seed: string): () => number {
  let state = [...seed].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) % 2147483647, 7) || 7;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

/** Stars for one world, all in the space outside its disc; the first few are bright. */
function starsFor(seed: string, disc: number) {
  const next = randomFrom(seed);
  const stars: { x: number; y: number; r: number; alpha: number; colour: string; delay: number }[] = [];
  for (let tries = 0; stars.length < STARS && tries < STARS * 20; tries++) {
    const x = next() * WIDTH;
    const y = next() * HEIGHT;
    if (Math.hypot(x - CENTRE.x, y - CENTRE.y) < disc + 4) continue;
    const weight = next() ** 3;
    const bright = stars.length < BRIGHT;
    stars.push({
      x,
      y,
      r: bright ? 1.9 : 0.7 + weight * 0.9,
      alpha: bright ? 1 : 0.45 + weight * 0.55,
      colour: COLOURS[Math.floor(next() * COLOURS.length)]!,
      delay: -next() * 7,
    });
  }
  return stars;
}

/** Decorative sky layer over the card art and its scrim. */
export function PlanetSky({ planetId, look }: { planetId: string; look: PlanetLook | undefined }) {
  const disc = look ? DISC[look] : 0;
  const stars = useMemo(() => starsFor(planetId, disc), [planetId, disc]);
  return (
    <svg
      className="gx-rp-sky"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      preserveAspectRatio="xMidYMid slice"
      style={{ "--disc": `${disc}px` } as CSSProperties}
    >
      <defs>
        <radialGradient id="gx-haze">
          <stop offset="0" stopColor="#5d7fc4" stopOpacity="0.36" />
          <stop offset="1" stopColor="#5d7fc4" stopOpacity="0" />
        </radialGradient>
      </defs>
      <ellipse cx="34" cy="30" rx="150" ry="70" fill="url(#gx-haze)" transform="rotate(-32 34 30)" />
      <ellipse cx="404" cy="66" rx="90" ry="44" fill="url(#gx-haze)" transform="rotate(48 404 66)" />
      {stars.map((star, index) => (
        <g
          key={index}
          className={index < TWINKLING ? "gx-rp-twinkle" : undefined}
          style={index < TWINKLING ? { animationDelay: `${star.delay}s` } : undefined}
          fill={star.colour}
        >
          {index < BRIGHT ? <circle cx={star.x} cy={star.y} r={star.r * 3.4} fillOpacity={0.14} /> : null}
          <circle cx={star.x} cy={star.y} r={star.r} fillOpacity={star.alpha} />
        </g>
      ))}
    </svg>
  );
}
