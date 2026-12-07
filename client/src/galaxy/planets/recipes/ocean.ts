// Ocean world (Kamino / Pacific-style): deep open ocean, ridges and reef shallows, scattered volcanic islands, heavy storm weather.
import { EARTH_CLOUDS_GLSL } from "../glsl/earthClouds";
import type { PlanetRecipe } from "../PlanetRecipe";

const OCEAN_GLSL = /* glsl */ `
${EARTH_CLOUDS_GLSL}

// Low-frequency warp field shared by seafloor and islands.
vec3 oceanWarp(vec3 p) {
  return vec3(
    fbm(p + vec3(1.3, 7.1, 2.9), 4),
    fbm(p + vec3(5.2, 1.7, 8.3), 4),
    fbm(p + vec3(9.1, 3.4, 6.6), 4));
}

// Seafloor: abyssal basins, mid-ocean ridges, volcanic island peaks breaking the surface.
float planetHeight(vec3 s) {
  vec3 p = s * 1.1 + uSeedOff;
  vec3 q = oceanWarp(p * 0.8);
  float basin = fbm(p * 1.2 + q, 6);
  float ridge = pow(1.0 - abs(gnoise(p * 2.5 + q * 2.0)), 4.0);
  float h = -0.16 + basin * 0.12 + ridge * 0.07 + fbm(p * 8.0 + q * 2.0, 5) * 0.04;
  vec2 w = worley(p * 9.0 + q);
  // Noise on the distance gives ragged coasts instead of round discs.
  float peak = pow(max(1.0 - (w.x + fbm(p * 40.0, 4) * 0.14) / 0.35, 0.0), 1.5);
  float isle = step(0.8, fract(w.y * 7.31)) * peak * smoothstep(0.3, 0.7, ridge + 0.3);
  return h + isle * (0.17 + erodedFbm(p * 30.0, s, 5) * 0.04);
}

// Terrain without run-off erosion: height only.
Terrain planetTerrain(vec3 s) {
  return Terrain(planetHeight(s), 0.0, 0.0);
}

// Water by depth with reef shallows and polar sea ice; islands are green with rocky peaks.
vec4 planetSurface(vec3 s, Terrain terrain) {
  float h = terrain.h;
  vec3 p = s * 1.1 + uSeedOff;
  float temp = 1.0 - pow(abs(s.y), 2.2) * 1.1 + fbm(p * 3.0 + 11.0, 4) * 0.12;
  if (h < 0.0) {
    float depth = -h;
    vec3 col = mix(vec3(0.003, 0.012, 0.036), vec3(0.008, 0.045, 0.085), exp(-depth * 10.0));
    // Light turquoise over reefs and sandy shallows.
    col = mix(col, vec3(0.03, 0.13, 0.13), exp(-depth * 30.0));
    col = mix(col, vec3(0.06, 0.25, 0.22), exp(-depth * 300.0) * 0.85);
    float water = 1.0;
    if (uOctaveBoost > 0) {
      // Offline renders only (card art): ocean-colour eddies tint the open water, plankton blooms wind through it
      // as teal threads, and wind streaks and calm slicks show in the sunglint as bright and dark lanes.
      vec3 ep = p * 5.0;
      vec3 eq = vec3(fbm(ep, 5), fbm(ep + vec3(4.1, 2.3, 7.7), 5), fbm(ep + vec3(8.3, 5.9, 1.4), 5));
      float eddy = smoothstep(0.4, 0.8, fbm(ep * 2.0 + eq * 3.0, 6) + 0.5);
      col = mix(col, col * 1.6 + vec3(0.0, 0.012, 0.016), eddy * 0.8);
      vec3 bp = s;
      for (int i = 0; i < 24 + uLoopZero; i++) {
        vec3 gA = noised(bp * 6.0 + uSeedOff + 3.0).yzw;
        vec3 gB = noised(bp * 19.0 + uSeedOff + 9.0).yzw;
        bp = normalize(bp + cross(bp, gA) * 0.002 + cross(bp, gB) * 0.0007);
      }
      float thread = pow(1.0 - min(abs(fbm(bp * 16.0 + uSeedOff + 13.0, 5)) * 6.0, 1.0), 2.0);
      float bloom = thread * smoothstep(0.5, 0.75, fbm(bp * 2.6 + uSeedOff + 27.0, 4) + 0.5);
      col = mix(col, vec3(0.012, 0.085, 0.085), bloom * 0.8 * exp(-depth * 4.0));
      float wind = fbm(vec3(p.x * 40.0, p.y * 12.0, p.z * 40.0) + eq * 2.0, 6) + 0.5;
      water = 0.6 + 0.4 * smoothstep(0.25, 0.75, wind);
    }
    float ice = smoothstep(0.08, 0.0, temp + fbm(p * 6.0, 4) * 0.1);
    col = mix(col, vec3(0.55, 0.60, 0.64), ice);
    return vec4(col, water * (1.0 - ice));
  }
  // Lit about as bright as the sea around them, so islands never read as dark dots.
  vec3 jungle = vec3(0.06, 0.12, 0.045);
  vec3 rock = vec3(0.13, 0.115, 0.1);
  vec3 beach = vec3(0.3, 0.27, 0.2);
  vec3 col = mix(jungle, vec3(0.035, 0.085, 0.035), smoothstep(0.4, 0.7, fbm(p * 220.0, 4) + 0.5));
  col = mix(col, rock, smoothstep(0.04, 0.1, h + fbm(p * 90.0, 4) * 0.03));
  col = mix(col, beach, smoothstep(0.007, 0.0, h) * 0.85);
  return vec4(col, 0.0);
}

// Floating-city and island lights, very sparse.
float planetLights(vec3 s, Terrain terrain) {
  float h = terrain.h;
  vec3 p = s * 1.1 + uSeedOff;
  vec2 c = worley(p * 50.0);
  float town = smoothstep(0.2, 0.0, c.x) * step(0.9, c.y);
  return clamp(town * smoothstep(0.7, 0.3, abs(s.y)) * (h > 0.0 ? 1.0 : 0.35), 0.0, 1.0);
}

// Open-ocean weather: storm systems broken into ragged cells, plus scattered trade-wind cumulus.
float planetClouds(vec3 s) {
  if (uOctaveBoost > 0) {
    // Offline renders only (card art): fronts, spiral storms, cell decks, cumulus fields and cirrus.
    return weatherClouds(s, 0.45, 7);
  }
  float d = earthClouds(s, 0.1, 4, 5.0);
  float br = fbm(s * 12.0 + uSeedOff + 70.0, 6) + 0.5;
  float fib = fbm(vec3(s.x * 10.0, s.y * 32.0, s.z * 10.0) + br * 1.5 + uSeedOff, 5) + 0.5;
  float broken = d * smoothstep(0.22, 0.55, br * 0.6 + fib * 0.5 + d * 0.3 - 0.2);
  float cum = smoothstep(0.58, 0.78, fbm(s * 28.0 + 9.0, 5) + 0.5) * smoothstep(-0.1, 0.2, fbm(s * 2.5 + 40.0, 3));
  return clamp(max(broken, cum * 0.7), 0.0, 1.0);
}
`;

export const OCEAN: PlanetRecipe = {
  id: "ocean",
  bakeGlsl: OCEAN_GLSL,
  reliefScale: 0.05,
  atmosphere: {
    top: 1.11,
    rayleighHeight: 0.022,
    mieHeight: 0.007,
    rayleighDepth: [0.07, 0.155, 0.38],
    mieDepth: 0.04,
    mieG: 0.76,
  },
  clouds: { spin: 0, height: 0.008, shadow: 0.55, bump: 0.001, opacity: 0.22 },
  ocean: { roughness: 0.34 },
  lights: { hex: "#ffc080", power: 0.9 },
  sunPower: 4,
  exposure: 1.4,
  axisTilt: 0.6,
  defaultSeed: 0.2,
};
