// Forest worlds (Naboo, jungle): green continents, lake country, shallow seas, small polar caps, Earth-like weather.
import { EARTH_CLOUDS_GLSL } from "../glsl/earthClouds";
import type { PlanetRecipe } from "../PlanetRecipe";

// Bake GLSL for a forest world; the biases set land share, cloud cover, and how lush the biomes are.
function forestGlsl(landBias: number, coverBias: number, moistBias: number): string {
  return /* glsl */ `
${EARTH_CLOUDS_GLSL}
const float LAND_BIAS = ${landBias.toFixed(3)};
const float COVER_BIAS = ${coverBias.toFixed(3)};
const float MOIST_BIAS = ${moistBias.toFixed(3)};

// Low-frequency warp field shared by height and biomes.
vec3 nabooWarp(vec3 p) {
  return vec3(
    fbm(p + vec3(1.3, 7.1, 2.9), 4),
    fbm(p + vec3(5.2, 1.7, 8.3), 4),
    fbm(p + vec3(9.1, 3.4, 6.6), 4));
}

// Continental mask before mountains: above 0 is land.
float nabooBase(vec3 p, vec3 q) {
  float cont = fbm(p + q * 1.1, 6);
  float coast = fbm(p * 4.5 + q * 2.5, 6) * 0.22;
  return cont + coast + LAND_BIAS;
}

// Elevation: warped continents, ridged chains, eroded hills, inland lakes.
float planetHeight(vec3 s) {
  vec3 p = s * 1.1 + uSeedOff;
  vec3 q = nabooWarp(p * 0.8);
  float base = nabooBase(p, q);
  if (base <= 0.0) return base * 0.55;
  float inland = smoothstep(0.0, 0.18, base);
  float chain = pow(1.0 - abs(gnoise(p * 1.7 + q * 1.6)), 6.0) * smoothstep(-0.1, 0.25, fbm(p * 2.0 + 17.0, 3));
  float ero = erodedFbm(p * 4.0 + q, s, 8);
  float h = max(base * 0.55 + inland * (chain * (0.3 + ero) * 0.6 + ero * 0.18 + 0.03), 0.002);
  vec2 w = worley(p * 13.0 + q * 1.5 + fbm(p * 30.0, 3) * 0.8);
  float lakeZone = smoothstep(0.05, 0.25, fbm(p * 2.2 + 4.0, 3));
  float lakeR = 0.2 * lakeZone * step(0.55, w.y) - h * 0.9;
  return w.x < lakeR ? -0.008 : h;
}

// Biome albedo (linear) and water mask.
vec4 planetSurface(vec3 s, float h) {
  vec3 p = s * 1.1 + uSeedOff;
  float lat = abs(s.y);
  float temp = 1.0 - pow(lat, 2.2) * 1.15 - max(h, 0.0) * 0.6 + fbm(p * 3.0 + 11.0, 4) * 0.15;
  if (h < 0.0) {
    float depth = -h;
    vec3 col = mix(vec3(0.003, 0.013, 0.034), vec3(0.010, 0.055, 0.075), exp(-depth * 14.0));
    col = mix(col, vec3(0.028, 0.110, 0.105), exp(-depth * 70.0));
    float ice = smoothstep(0.1, 0.0, temp + fbm(p * 6.0, 4) * 0.1);
    col = mix(col, vec3(0.55, 0.60, 0.64), ice);
    return vec4(col, 1.0 - ice);
  }
  float moist = MOIST_BIAS + fbm(p * 1.8 + 21.0, 5) * 0.9;
  float patchy = fbm(p * 9.0 + 3.0, 5);
  vec3 forest = vec3(0.026, 0.064, 0.020);
  vec3 meadow = vec3(0.072, 0.135, 0.040);
  vec3 swamp = vec3(0.032, 0.056, 0.028);
  vec3 dry = vec3(0.115, 0.095, 0.058);
  vec3 tundra = vec3(0.082, 0.080, 0.064);
  vec3 rock = vec3(0.105, 0.096, 0.086);
  vec3 snow = vec3(0.70, 0.73, 0.76);
  vec3 sand = vec3(0.25, 0.21, 0.145);
  vec3 col = mix(meadow, forest, smoothstep(0.45, 0.85, moist + patchy * 0.6));
  col = mix(col, swamp, smoothstep(0.85, 1.15, moist) * smoothstep(0.08, 0.02, h));
  col = mix(col, dry, smoothstep(0.35, 0.1, moist) * smoothstep(0.55, 0.8, temp));
  col = mix(col, tundra, smoothstep(0.42, 0.25, temp));
  col = mix(col, rock, smoothstep(0.28, 0.5, h) * 0.85);
  col = mix(col, snow, smoothstep(0.16, 0.05, temp));
  col = mix(col, sand, smoothstep(0.006, 0.0, h) * smoothstep(0.9, 0.5, moist) * 0.5);
  col *= 0.82 + 0.36 * (fbm(p * 28.0, 4) + 0.5);
  return vec4(col, 0.0);
}

// Theed and lowland towns: sparse clusters near coasts in the temperate band.
float planetLights(vec3 s, float h) {
  if (h <= 0.0) return 0.0;
  vec3 p = s * 1.1 + uSeedOff;
  float settle = smoothstep(0.14, 0.0, h) * smoothstep(0.75, 0.4, abs(s.y)) * smoothstep(0.1, 0.35, fbm(p * 3.0 + 40.0, 4));
  vec2 c = worley(p * 60.0);
  float town = smoothstep(0.22, 0.0, c.x) * step(0.6, c.y);
  vec2 c2 = worley(p * 110.0 + 5.0);
  float hamlet = smoothstep(0.2, 0.0, c2.x) * step(0.7, c2.y) * 0.45;
  return clamp((town + hamlet) * settle, 0.0, 1.0);
}

// Earth-like weather at this world's cover.
float planetClouds(vec3 s) {
  return earthClouds(s, COVER_BIAS, 3, 4.5);
}
`;
}

// Builds a forest-world recipe from its three knobs.
function forestRecipe(id: string, landBias: number, coverBias: number, moistBias: number): PlanetRecipe {
  return {
    id,
    bakeGlsl: forestGlsl(landBias, coverBias, moistBias),
    reliefScale: 0.15,
    atmosphere: {
      top: 1.11,
      rayleighHeight: 0.022,
      mieHeight: 0.007,
      rayleighDepth: [0.065, 0.145, 0.36],
      mieDepth: 0.04,
      mieG: 0.76,
    },
    // Default cloud cover 16% for forest and jungle (user 2026-11-20).
    clouds: { spin: 0, height: 0.008, shadow: 0.45, bump: 0.003, opacity: 0.16 },
    ocean: { roughness: 0.26 },
    lights: { hex: "#ffa45a", power: 0.5 },
    sunPower: 4,
    exposure: 1.4,
    axisTilt: 0.65,
  };
}

/** Temperate green continents and lakes. */
export const NABOO: PlanetRecipe = forestRecipe("naboo", 0.035, 0.0, 0.6);

/** Wetter, greener, cloudier world with more land (Kashyyyk, Yavin 4). */
export const JUNGLE: PlanetRecipe = forestRecipe("jungle", 0.16, 0.1, 1.05);
