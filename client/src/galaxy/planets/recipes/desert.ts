// Desert (Tatooine-style): tan dune basins, rust highlands, basalt patches, salt flats, craters, canyons, wispy dust-haze cloud.
import { CRATERS_GLSL } from "../glsl/craters";
import type { PlanetRecipe } from "../PlanetRecipe";

const DESERT_GLSL = /* glsl */ `
${CRATERS_GLSL}
// Low-frequency warp field shared by height and biomes.
vec3 desertWarp(vec3 p) {
  return vec3(
    fbm(p + vec3(1.3, 7.1, 2.9), 4),
    fbm(p + vec3(5.2, 1.7, 8.3), 4),
    fbm(p + vec3(9.1, 3.4, 6.6), 4));
}

// Elevation: basins with dune fields, eroded rust highlands with dry washes, mesas, canyons, craters.
Terrain planetTerrain(vec3 s) {
  vec3 p = s * 1.1 + uSeedOff;
  vec3 q = desertWarp(p * 0.7);
  vec4 contD = fbmd(p * 1.2 + q, 5);
  float cont = contD.x;
  float high = smoothstep(-0.06, 0.2, cont);
  float ero = erodedFbm(p * 3.5 + q, s, 8);
  float h = 0.04 + cont * 0.12 + high * (0.1 + ero * 0.35);
  float mesa = smoothstep(0.55, 0.75, fbm(p * 5.0 + q * 2.0, 4) + 0.5);
  h += mesa * 0.05 * high;
  float phase = dot(p, vec3(0.6, 0.2, 0.77)) * 70.0 + fbm(p * 8.0 + q, 4) * 14.0;
  float dune = pow(0.5 + 0.5 * sin(phase), 1.6);
  float duneZone = smoothstep(0.0, 0.5, fbm(p * 3.0 + 7.0, 3) + 0.5);
  h += (1.0 - high) * duneZone * dune * 0.012;
  float ch = 1.0 - abs(gnoise(p * 2.6 + q * 1.8));
  h -= smoothstep(0.9, 0.99, ch) * high * 0.045;
  h += craterField(p, 4.0, 0.05, 0.04) + craterField(p, 14.0, 0.07, 0.014);
  // Dry washes cut by flash floods, only on the highlands; the dune basins stay smooth.
  Erosion er = erosionFilter(s, contD.yzw * (1.1 * 1.2 * 0.35), 12.0, 0.01, erosionMaxFreq(), 0.4);
  return Terrain(max(h + er.h * high, 0.002), er.gully * high, er.ridge * high);
}

// Desert albedo (linear): pale pink-tan plains, sharp-edged rust blotches, brown patches, fine drainage veins.
vec4 planetSurface(vec3 s, Terrain terrain) {
  float h = terrain.h;
  vec3 p = s * 1.1 + uSeedOff;
  vec3 q = desertWarp(p * 0.7);
  vec3 sand = vec3(0.53, 0.345, 0.225);
  vec3 pale = vec3(0.60, 0.44, 0.31);
  vec3 rust = vec3(0.34, 0.145, 0.045);
  vec3 brown = vec3(0.13, 0.065, 0.048);
  vec3 frost = vec3(0.60, 0.60, 0.64);
  float tone = fbm(p * 1.8 + q * 1.4 + 3.0, 6) + 0.5 + fbm(p * 14.0, 4) * 0.1;
  vec3 col = mix(sand, pale, smoothstep(0.5, 0.25, tone) * 0.55);
  col = mix(col, rust, smoothstep(0.55, 0.62, tone));
  float dark = fbm(p * 3.0 + q * 1.2 + 19.0, 6) + 0.5 + fbm(p * 20.0, 3) * 0.2;
  col = mix(col, brown, smoothstep(0.78, 0.88, dark) * 0.8);
  col = mix(col, rust * 0.75, smoothstep(0.22, 0.5, h) * 0.4);
  float vein = 1.0 - abs(gnoise(p * 30.0 + q * 3.0));
  float vein2 = 1.0 - abs(gnoise(p * 17.0 + q * 2.0 + 8.0));
  col *= 1.0 - 0.28 * smoothstep(0.972, 0.997, vein) - 0.2 * smoothstep(0.975, 0.997, vein2);
  col = mix(col, frost, smoothstep(0.9, 0.98, abs(s.y) + fbm(p * 6.0, 3) * 0.05) * 0.7);
  float mottle = fbm(p * 9.0 + q * 2.0, 5) + 0.5;\n  col *= (0.62 + 0.75 * mottle) * (0.8 + 0.4 * (fbm(p * 45.0, 4) + 0.5));
  return vec4(col, 0.0);
}

// Sparse outposts on the flats.
float planetLights(vec3 s, Terrain terrain) {
  float h = terrain.h;
  vec3 p = s * 1.1 + uSeedOff;
  float settle = smoothstep(0.09, 0.04, h) * smoothstep(0.8, 0.4, abs(s.y)) * smoothstep(0.1, 0.4, fbm(p * 3.0 + 40.0, 4));
  vec2 c = worley(p * 70.0);
  return clamp(smoothstep(0.2, 0.0, c.x) * step(0.8, c.y) * settle, 0.0, 1.0);
}

// Wind-streaked cloud masses: dense bright banks with ragged streaky edges, clear gaps between.
float planetClouds(vec3 s) {
  vec3 w = s * 2.2 + uSeedOff;
  vec3 q = vec3(fbm(w, 4), fbm(w + vec3(5.2, 1.3, 2.8), 4), fbm(w + vec3(1.7, 9.2, 4.1), 4));
  float cover = smoothstep(-0.02, 0.3, fbm(s * 1.4 + uSeedOff + 30.0, 4) + 0.6 * fbm(w * 1.5 + q, 4) + 0.2);
  float streak = fbm(vec3(s.x * 4.0, s.y * 13.0, s.z * 4.0) + q * 2.4, 7) + 0.5;
  float wisp = smoothstep(0.34, 0.7, streak);
  float puff = smoothstep(0.42, 0.78, fbm(w * 6.0 + q * 2.5, 6) + 0.5);
  return clamp(cover * (wisp * 0.75 + puff * 0.7), 0.0, 1.0);
}
`;

export const DESERT: PlanetRecipe = {
  id: "desert",
  bakeGlsl: DESERT_GLSL,
  reliefScale: 0.11,
  atmosphere: {
    top: 1.12,
    rayleighHeight: 0.02,
    mieHeight: 0.009,
    rayleighDepth: [0.06, 0.13, 0.31],
    mieDepth: 0.045,
    mieG: 0.72,
  },
  // Default cloud cover 22% (user 2026-11-20).
  clouds: { spin: 0, height: 0.006, shadow: 0.35, bump: 0.0007, opacity: 0.22 },
  ocean: { roughness: 0.5 },
  lights: { hex: "#ffb060", power: 0.35 },
  sunPower: 4,
  exposure: 1.5,
  axisTilt: 0.5,
};
