// Forest worlds (Naboo, jungle): green continents with river systems and canopy texture, lake country, shallow seas,
// small polar caps, weather built per cloud type.
import { CHANNELS_GLSL } from "../glsl/channels";
import { EARTH_CLOUDS_GLSL } from "../glsl/earthClouds";
import type { PlanetRecipe } from "../PlanetRecipe";

// Bake GLSL for a forest world; the biases set land share, cloud cover, and how lush the biomes are.
function forestGlsl(landBias: number, coverBias: number, moistBias: number): string {
  return /* glsl */ `
${EARTH_CLOUDS_GLSL}
${CHANNELS_GLSL}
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

// Elevation: warped continents, ridged chains, eroded hills with run-off gullies, inland lakes.
Terrain planetTerrain(vec3 s) {
  vec3 p = s * 1.1 + uSeedOff;
  vec3 q = nabooWarp(p * 0.8);
  vec4 cont = fbmd(p + q * 1.1, 6);
  float base = cont.x + fbm(p * 4.5 + q * 2.5, 6) * 0.22 + LAND_BIAS;
  if (base <= 0.0) return Terrain(base * 0.55, 0.0, 0.0);
  float inland = smoothstep(0.0, 0.18, base);
  vec4 cn = noised(p * 1.7 + q * 1.6);
  float chainMask = smoothstep(-0.1, 0.25, fbm(p * 2.0 + 17.0, 3));
  float crest = 1.0 - abs(cn.x);
  float chain = pow(crest, 6.0) * chainMask;
  // Six octaves and low lowland hills: seen from orbit, land is smooth outside the ranges.
  float ero = erodedFbm(p * 4.0 + q, s, 6);
  float h = base * 0.55 + inland * (chain * (0.3 + ero) * 0.6 + ero * 0.08 + 0.03);
  // Fall line for run-off: continent slope plus the flanks of the ranges (warp ignored).
  vec3 dChain = -6.0 * pow(crest, 5.0) * sign(cn.x) * cn.yzw * (1.7 * chainMask);
  vec3 slope = 1.1 * (0.55 * cont.yzw + inland * 0.18 * dChain);
  Erosion er = erosionFilter(s, slope, 14.0, 0.004, erosionMaxFreq(), 0.35);
  h = max(h + er.h * inland, 0.002);
  vec2 w = worley(p * 13.0 + q * 1.5 + fbm(p * 30.0, 3) * 0.8);
  float lakeZone = smoothstep(0.05, 0.25, fbm(p * 2.2 + 4.0, 3));
  float lakeR = 0.2 * lakeZone * step(0.55, w.y) - h * 0.9;
  if (w.x < lakeR) return Terrain(-0.008, 0.0, 0.0);
  return Terrain(h, er.gully * inland, er.ridge * inland);
}

// Biome albedo (linear) and water mask.
vec4 planetSurface(vec3 s, Terrain terrain) {
  float h = terrain.h;
  vec3 p = s * 1.1 + uSeedOff;
  float lat = abs(s.y);
  // Ridges run colder than the valleys between them, so snow follows the crests.
  float temp = 1.0 - pow(lat, 2.2) * 1.15 - max(h, 0.0) * 0.6 + fbm(p * 3.0 + 11.0, 4) * 0.15 - terrain.ridge * 0.12 * uErosionColor;
  if (h < 0.0) {
    float depth = -h;
    vec3 col = mix(vec3(0.003, 0.013, 0.034), vec3(0.010, 0.055, 0.075), exp(-depth * 14.0));
    // Light turquoise over sandy shallows near coasts and islands.
    col = mix(col, vec3(0.028, 0.110, 0.105), exp(-depth * 70.0));
    col = mix(col, vec3(0.06, 0.24, 0.22), exp(-depth * 260.0) * 0.8);
    float ice = smoothstep(0.1, 0.0, temp + fbm(p * 6.0, 4) * 0.1);
    col = mix(col, vec3(0.55, 0.60, 0.64), ice);
    return vec4(col, 1.0 - ice);
  }
  // Moisture: wet near the sea and on windward slopes, dry deep inland, in the lee of high ground and in the
  // subtropical belts. Trade winds blow west near the equator, westerlies east at mid latitudes.
  vec4 cont = fbmd(p + nabooWarp(p * 0.8) * 1.1, 4);
  float inland = max(cont.x + LAND_BIAS, 0.0);
  vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), s) + vec3(1e-5));
  float windward = dot(cont.yzw, east) * mix(-1.0, 1.0, smoothstep(0.4, 0.6, lat));
  float moist = MOIST_BIAS + fbm(p * 1.8 + 21.0, 5) * 0.7 + 0.3 * exp(-inland * 10.0) - inland * 0.9
    + clamp(windward * 0.25, -0.3, 0.3) - 0.25 * exp(-pow((lat - 0.45) / 0.12, 2.0));
  float patchy = fbm(p * 9.0 + 3.0, 5);
  // Terrain detail for color only (shading stays low): valleys and drainage lines hold water and vegetation,
  // spurs dry out. Kept to a few octaves so it reads as landforms, not speckle.
  float fine = erodedFbm(p * 12.0 + 5.0, s, 4);
  vec3 dw = vec3(fbm(p * 3.0 + 60.0, 3), fbm(p * 3.0 + 70.0, 3), fbm(p * 3.0 + 80.0, 3));
  float drain = pow(1.0 - abs(gnoise(p * 7.0 + dw * 1.5)), 14.0) * smoothstep(0.02, 0.0, terrain.ridge * 0.1 + max(h - 0.2, 0.0));
  moist += -fine * 0.25 + drain * 0.3;
  // Muted, real-world biome colors: olive forest, grassland, tan steppe and desert, brown cold uplands.
  // Forest runs from olive to a deep blue-green in broad stands, and lighter cloud forest on high ground.
  vec3 forest = mix(vec3(0.030, 0.054, 0.022), vec3(0.016, 0.042, 0.026), smoothstep(-0.12, 0.12, fbm(p * 5.0 + 91.0, 3)));
  forest = mix(forest, vec3(0.045, 0.068, 0.026), smoothstep(0.1, 0.25, h) * 0.6);
  vec3 grass = vec3(0.078, 0.105, 0.046);
  vec3 steppe = vec3(0.140, 0.120, 0.070);
  vec3 desert = vec3(0.230, 0.170, 0.100);
  vec3 upland = vec3(0.110, 0.086, 0.060);
  vec3 swamp = vec3(0.032, 0.050, 0.028);
  vec3 tundra = vec3(0.082, 0.080, 0.064);
  vec3 rock = vec3(0.105, 0.096, 0.086);
  vec3 snow = vec3(0.70, 0.73, 0.76);
  vec3 sand = vec3(0.25, 0.21, 0.145);
  vec3 col = mix(upland, desert, smoothstep(0.45, 0.75, temp));
  col = mix(col, steppe, smoothstep(0.05, 0.3, moist));
  col = mix(col, grass, smoothstep(0.3, 0.55, moist + patchy * 0.3));
  col = mix(col, forest, smoothstep(0.55, 0.9, moist + patchy * 0.5));
  col = mix(col, swamp, smoothstep(0.85, 1.15, moist) * smoothstep(0.08, 0.02, h));
  // Canopy: clumped tree crowns over the wooded lowlands, on bakes sharp enough to hold them.
  float wooded = smoothstep(0.55, 0.9, moist + patchy * 0.5) * smoothstep(0.42, 0.3, h) * smoothstep(0.3, 0.45, temp);
  float crowns = worleyFit(p * 120.0 + dw, 132.0) * 0.55 + worleyFit(p * 300.0, 330.0) * 0.45;
  col *= 1.0 + wooded * (crowns - 0.55) * 1.1;
  // Mist pools pale in the wooded valleys.
  float mist = terrain.gully * wooded * smoothstep(0.03, 0.12, h) * smoothstep(-0.1, 0.25, fbm(p * 8.0 + 33.0, 3));
  col = mix(col, vec3(0.30, 0.34, 0.36), mist * 0.3 * uErosionColor);
  col = mix(col, tundra, smoothstep(0.42, 0.25, temp));
  col = mix(col, rock, smoothstep(0.28, 0.5, h) * 0.85);
  // Bare rock on crests, denser forest along the gullies where run-off collects.
  col = mix(col, rock, terrain.ridge * smoothstep(0.06, 0.2, h) * 0.7 * uErosionColor);
  col = mix(col, forest * 0.85, terrain.gully * 0.5 * uErosionColor);
  // Valleys sit a little darker, spurs a little lighter and browner.
  col *= 1.0 - 0.1 * clamp(-fine * 2.0, 0.0, 1.0);
  col = mix(col, upland * 1.2, clamp(fine * 2.0, 0.0, 1.0) * 0.12);
  col = mix(col, snow, smoothstep(0.16, 0.05, temp));
  col = mix(col, sand, smoothstep(0.006, 0.0, h) * smoothstep(0.9, 0.5, moist) * 0.5);
  col *= 0.88 + 0.24 * (fbm(p * 28.0, 4) + 0.5);
  // Rivers: a branching network over the wet lowlands, muddy water between pale sandbars, unfrozen ground only.
  float basin = smoothstep(0.25, 0.55, moist) * smoothstep(0.16, 0.07, h) * smoothstep(0.3, 0.45, temp);
  float bars = branches(p, dw, 5.0, 0.016);
  float river = branches(p, dw, 5.0, 0.0075) * basin;
  col = mix(col, sand, bars * basin * 0.3);
  col = mix(col, vec3(0.125, 0.105, 0.065), river * 0.9);
  return vec4(col, river * 0.7);
}

// Theed and lowland towns: sparse clusters near coasts in the temperate band.
float planetLights(vec3 s, Terrain terrain) {
  float h = terrain.h;
  if (h <= 0.0) return 0.0;
  vec3 p = s * 1.1 + uSeedOff;
  float settle = smoothstep(0.14, 0.0, h) * smoothstep(0.75, 0.4, abs(s.y)) * smoothstep(0.1, 0.35, fbm(p * 3.0 + 40.0, 4));
  vec2 c = worley(p * 60.0);
  float town = smoothstep(0.22, 0.0, c.x) * step(0.6, c.y);
  vec2 c2 = worley(p * 110.0 + 5.0);
  float hamlet = smoothstep(0.2, 0.0, c2.x) * step(0.7, c2.y) * 0.45;
  return clamp((town + hamlet) * settle, 0.0, 1.0);
}

// Weather by cloud type at this world's cover.
float planetClouds(vec3 s) {
  return weatherClouds(s, COVER_BIAS, 5, 1.0);
}
`;
}

// Builds a forest-world recipe from its three knobs.
function forestRecipe(id: string, landBias: number, coverBias: number, moistBias: number): PlanetRecipe {
  return {
    id,
    bakeGlsl: forestGlsl(landBias, coverBias, moistBias),
    reliefScale: 0.07,
    // A thin shell: the haze hugs the limb as a crisp line instead of a wide glow.
    atmosphere: {
      top: 1.06,
      rayleighHeight: 0.012,
      mieHeight: 0.007,
      rayleighDepth: [0.05, 0.11, 0.27],
      mieDepth: 0.04,
      mieG: 0.76,
    },
    // Cover comes from the weather itself (coverBias), so the densest cloud is opaque.
    clouds: { spin: 0, height: 0.012, shadow: 0.8, bump: 0.01, bumpStep: 0.0024, opacity: 1, selfShadow: 0.8, solidity: 3.2 },
    ocean: { roughness: 0.26 },
    lights: { hex: "#ffa45a", power: 0.5 },
    sunPower: 4,
    exposure: 1.4,
    axisTilt: 0.65,
  };
}

/** Temperate green continents and lakes. */
export const NABOO: PlanetRecipe = forestRecipe("naboo", 0.035, 0.15, 0.6);

/** Wetter, greener, cloudier world with more land (Kashyyyk, Yavin 4). */
export const JUNGLE: PlanetRecipe = forestRecipe("jungle", 0.16, 0.3, 1.05);
