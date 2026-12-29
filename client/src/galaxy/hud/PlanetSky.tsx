// The sky behind the planet on the planet card: a nebula and a starfield of each world's own.
import { useMemo, type CSSProperties } from "react";

// The card art's own size in card pixels; the sky is drawn in the same space.
const WIDTH = 430;
const HEIGHT = 210;
// The solid globe in that space, the same for every look (one camera renders them all). Its atmosphere lies outside it.
const GLOBE = { x: 214, y: 192, r: 186 };
// Keeps stars out of the bright part of the atmosphere.
const STAR_CLEARANCE = 10;
const STARS = 95;
const BRIGHT = 4;
const TWINKLING = 12;
const COLOURS = ["#eef3f6", "#eef3f6", "#eef3f6", "#bcd4ff", "#ffe2bd"] as const;
const BOX = { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, preserveAspectRatio: "xMidYMid slice" } as const;

/** A repeatable 0..1 sequence from a planet id. */
function randomFrom(seed: string): () => number {
  let state = [...seed].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) % 2147483647, 7) || 7;
  return () => (state = (state * 16807) % 2147483647) / 2147483647;
}

/** One world's sky: its nebula seed and its stars outside the globe, the first few bright. */
function skyFor(planetId: string, globe: number) {
  const next = randomFrom(planetId);
  const nebula = Math.floor(next() * 1000);
  const stars: { x: number; y: number; r: number; alpha: number; colour: string; delay: number }[] = [];
  for (let tries = 0; stars.length < STARS && tries < STARS * 20; tries++) {
    const x = next() * WIDTH;
    const y = next() * HEIGHT;
    if (Math.hypot(x - GLOBE.x, y - GLOBE.y) < globe + STAR_CLEARANCE) continue;
    const weight = next() ** 5;
    const bright = stars.length < BRIGHT;
    stars.push({
      x,
      y,
      r: bright ? 1.4 : 0.42 + weight * 0.85,
      alpha: bright ? 1 : 0.35 + weight * 0.65,
      colour: COLOURS[Math.floor(next() * COLOURS.length)]!,
      delay: -next() * 7,
    });
  }
  return { nebula, stars };
}

/** Decorative sky, light added over the card art and hidden by the globe (`hasGlobe` when the card has art). */
export function PlanetSky({ planetId, hasGlobe }: { planetId: string; hasGlobe: boolean }) {
  const globe = hasGlobe ? GLOBE.r : 0;
  const { nebula, stars } = useMemo(() => skyFor(planetId, globe), [planetId, globe]);
  return (
    <div className="gx-rp-sky" style={{ "--globe": `${globe}px` } as CSSProperties}>
      <svg className="gx-rp-nebula" {...BOX}>
        <filter id="gx-nebula" x="0" y="0" width="100%" height="100%" colorInterpolationFilters="sRGB">
          <feTurbulence type="fractalNoise" baseFrequency="0.009 0.013" numOctaves="5" seed={nebula} />
          {/* Red noise becomes the gas density, green noise drifts the blue toward violet. */}
          <feColorMatrix values="0 0.2 0 0 0.18  0 0.08 0 0 0.36  0 0 0 0 0.58  2.4 0 0 0 -0.85" />
        </filter>
        <rect width={WIDTH} height={HEIGHT} filter="url(#gx-nebula)" />
      </svg>
      <svg {...BOX}>
        <radialGradient id="gx-star-glow">
          <stop offset="0" stopColor="#dbe6ff" stopOpacity="0.5" />
          <stop offset="1" stopColor="#dbe6ff" stopOpacity="0" />
        </radialGradient>
        {stars.map((star, index) => (
          <g
            key={index}
            className={index < TWINKLING ? "gx-rp-twinkle" : undefined}
            style={index < TWINKLING ? { animationDelay: `${star.delay}s` } : undefined}
          >
            {index < BRIGHT ? <circle cx={star.x} cy={star.y} r={star.r * 4} fill="url(#gx-star-glow)" /> : null}
            <circle cx={star.x} cy={star.y} r={star.r} fill={star.colour} fillOpacity={star.alpha} />
          </g>
        ))}
      </svg>
    </div>
  );
}
