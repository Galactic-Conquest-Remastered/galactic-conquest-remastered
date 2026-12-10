// Barren rock world (Moon-style): grey regolith highlands, dark basalt plains with wrinkle ridges, heavy cratering
// at four scales, young craters with bright ray systems, banded canyons, no air and no weather.
import { CHANNELS_GLSL } from "../glsl/channels";
import { CRATERS_GLSL } from "../glsl/craters";
import type { PlanetRecipe } from "../PlanetRecipe";

const ROCK_GLSL = /* glsl */ `
${CRATERS_GLSL}
${CHANNELS_GLSL}

// Grid (cells per radian) and share of cells that hold a young ray crater.
const float RAY_FREQ = 2.6;
const float RAY_SHARE = 0.22;

// Basalt plains 0..1: the low basins, flooded to a ragged shore. basin is the broad basin field.
float rockMare(vec3 p, float basin) {
  return smoothstep(0.0, -0.05, basin + 0.07 + fbm(p * 6.0 + 7.0, 4) * 0.07);
}

// Canyons 0..1: a few long rifts across the highlands.
float rockCanyons(vec3 p, float mare) {
  float rift = 1.0 - abs(gnoise(p * 1.7 + 61.0 + fbm(p * 5.0 + 9.0, 3) * 0.25));
  float zone = smoothstep(0.08, 0.25, fbm(p * 1.3 + 40.0, 3)) * (1.0 - mare);
  return smoothstep(0.94, 0.992, rift) * zone;
}

// Highlands with flooded basins, dense overlapping craters at four scales, ray craters, canyons, eroded ridges.
Terrain planetTerrain(vec3 s) {
  vec3 p = s * 1.1 + uSeedOff;
  vec4 basin = fbmd(p * 1.4 + 3.0, 5);
  float mare = rockMare(p, basin.x);
  float h = 0.1 + basin.x * 0.1 + erodedFbm(p * 3.0, s, 7) * 0.12;
  // Lava filled the basins level, burying their oldest craters; wrinkle ridges cross the plains.
  h = mix(h, 0.055, mare * 0.85);
  h += mare * exp(-pow(lineaDist(p, s, 4.5, vec3(21.0, 3.0, 47.0)) / 0.005, 2.0)) * 0.004;
  float old = 1.0 - 0.75 * mare;
  h += (craterBowls(p, 3.5, 0.3, 0.05) + craterBowls(p, 9.0, 0.4, 0.028)) * old
    + craterBowls(p, 24.0, 0.5, 0.014) * (1.0 - 0.4 * mare) + craterBowls(p, 60.0, 0.55, 0.006);
  h -= rockCanyons(p, mare) * 0.05;
  vec4 rc = rayCrater(s, RAY_FREQ, RAY_SHARE, floor(uSeedOff * 5.0));
  if (rc.x < 1.7) h += craterShape(rc.x, 0.03 + rc.w, 1.0);
  // Old run-off channels down the basin walls, shallow next to the craters.
  Erosion er = erosionFilter(s, basin.yzw * (1.1 * 1.4 * 0.1), 12.0, 0.003, erosionMaxFreq(), 0.35);
  return Terrain(max(h + er.h, 0.002), er.gully * 0.4, er.ridge * 0.4);
}

// Grey regolith with brown tint, dark basalt plains, banded canyon walls, bright ejecta and rays round young craters.
vec4 planetSurface(vec3 s, Terrain terrain) {
  float h = terrain.h;
  vec3 p = s * 1.1 + uSeedOff;
  vec3 high = vec3(0.24, 0.225, 0.205);
  vec3 low = vec3(0.085, 0.082, 0.08);
  vec3 tint = vec3(0.27, 0.22, 0.17);
  vec3 ejecta = vec3(0.46, 0.45, 0.43);
  float basin = fbm(p * 1.4 + 3.0, 5);
  float mare = rockMare(p, basin);
  vec3 col = mix(high, high * 0.8, smoothstep(0.02, -0.14, basin));
  col = mix(col, tint, smoothstep(0.55, 0.8, fbm(p * 5.0 + 9.0, 4) + 0.5) * 0.45);
  // Basalt plains: flows of slightly different age and tone.
  col = mix(col, low * mix(0.85, 1.35, smoothstep(-0.1, 0.1, fbm(p * 4.0 + 55.0, 4))), mare * 0.9);
  // Canyon walls show the rock's layers.
  float canyon = rockCanyons(p, mare);
  col *= 1.0 - canyon * (0.25 + 0.2 * sin(h * 900.0));
  col *= 0.8 + 0.4 * (fbmFit(p * 36.0, 4, 40.0) + 0.5);
  col *= 0.88 + 0.5 * clamp(h - 0.1, 0.0, 0.12) / 0.12 * 0.4;
  col = mix(col, ejecta, craterRays(rayCrater(s, RAY_FREQ, RAY_SHARE, floor(uSeedOff * 5.0))) * 0.85);
  return vec4(col, 0.0);
}

// No emission.
float planetLights(vec3 s, Terrain terrain) {
  float h = terrain.h;
  return 0.0;
}

// No weather.
float planetClouds(vec3 s) {
  return 0.0;
}
`;

export const ROCK: PlanetRecipe = {
  id: "rock",
  bakeGlsl: ROCK_GLSL,
  reliefScale: 0.24,
  atmosphere: {
    top: 1.02,
    rayleighHeight: 0.01,
    mieHeight: 0.005,
    rayleighDepth: [0.004, 0.006, 0.01],
    mieDepth: 0,
    mieG: 0.7,
  },
  clouds: { spin: 0, height: 0.004, shadow: 0, bump: 0 },
  ocean: { roughness: 0.5 },
  lights: { hex: "#000000", power: 0 },
  sunPower: 4,
  exposure: 1.55,
  axisTilt: 0.5,
};
