// Barren rock world (Moon-style): grey regolith, dark basalt basins, heavy cratering, no air and no weather.
import { CRATERS_GLSL } from "../glsl/craters";
import type { PlanetRecipe } from "../PlanetRecipe";

const ROCK_GLSL = /* glsl */ `
${CRATERS_GLSL}

// Highlands with dark basins, dense overlapping craters at four scales, eroded ridges.
float planetHeight(vec3 s) {
  vec3 p = s * 1.1 + uSeedOff;
  float basin = fbm(p * 1.4 + 3.0, 5);
  float h = 0.1 + basin * 0.1 + erodedFbm(p * 3.0, s, 7) * 0.12;
  h = mix(h, 0.06, smoothstep(0.02, -0.12, basin) * 0.6);
  h += craterField(p, 3.5, 0.3, 0.05) + craterField(p, 9.0, 0.4, 0.028) + craterField(p, 24.0, 0.5, 0.014) + craterField(p, 60.0, 0.55, 0.006);
  return max(h, 0.002);
}

// Grey regolith with brown tint, dark basin floors, brighter fresh rims.
vec4 planetSurface(vec3 s, float h) {
  vec3 p = s * 1.1 + uSeedOff;
  vec3 high = vec3(0.24, 0.225, 0.205);
  vec3 low = vec3(0.095, 0.09, 0.085);
  vec3 tint = vec3(0.27, 0.22, 0.17);
  float basin = fbm(p * 1.4 + 3.0, 5);
  vec3 col = mix(high, low, smoothstep(0.02, -0.14, basin));
  col = mix(col, tint, smoothstep(0.55, 0.8, fbm(p * 5.0 + 9.0, 4) + 0.5) * 0.45);
  col *= 0.8 + 0.4 * (fbm(p * 36.0, 4) + 0.5);
  col *= 0.88 + 0.5 * clamp(h - 0.1, 0.0, 0.12) / 0.12 * 0.4;
  return vec4(col, 0.0);
}

// No emission.
float planetLights(vec3 s, float h) {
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
  reliefScale: 0.3,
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
