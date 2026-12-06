// Volcanic world (Mustafar-style): black basalt and ash, lava vein networks and pools, glowing calderas, ash streaks.
import type { PlanetRecipe } from "../PlanetRecipe";

const VOLCANIC_GLSL = /* glsl */ `
// Low-frequency warp field shared by height, lava, and biomes.
vec3 lavaWarp(vec3 p) {
  return vec3(
    fbm(p + vec3(1.3, 7.1, 2.9), 4),
    fbm(p + vec3(5.2, 1.7, 8.3), 4),
    fbm(p + vec3(9.1, 3.4, 6.6), 4));
}

// Volcano cone at the nearest cell: x = cone height share, y = caldera core.
vec2 volcano(vec3 p) {
  vec2 w = worley(p * 4.0);
  float on = step(0.7, fract(w.y * 7.31));
  float d = w.x / mix(0.25, 0.45, fract(w.y * 13.7));
  return on * vec2(pow(max(1.0 - d, 0.0), 2.0), smoothstep(0.14, 0.06, d));
}

// Molten share 0..1: broken fracture veins, speckled flood patches, calderas, all inside active zones.
float lavaField(vec3 s) {
  vec3 p = s * 1.1 + uSeedOff;
  vec3 q = lavaWarp(p * 0.9);
  float zone = smoothstep(-0.02, 0.2, fbm(p * 1.6 + q * 1.2 + 11.0, 5));
  float broken = smoothstep(0.35, 0.6, fbm(p * 26.0 + q * 3.0, 5) + 0.5);
  float r1 = 1.0 - abs(gnoise(p * 6.0 + q * 3.0));
  float r2 = 1.0 - abs(gnoise(p * 15.0 + q * 4.0 + 3.0));
  float veins = max(smoothstep(0.95, 0.992, r1), smoothstep(0.94, 0.99, r2) * 0.7) * broken;
  float spk = smoothstep(0.6, 0.74, fbm(p * 20.0 + q * 4.0, 6) + 0.5 + fbm(p * 3.0 + 5.0, 3) * 0.3);
  return clamp(max((veins + spk) * zone, volcano(p).y), 0.0, 1.0);
}

// Elevation: eroded basalt highlands, volcano cones with sunken calderas, lava sitting low.
Terrain planetTerrain(vec3 s) {
  vec3 p = s * 1.1 + uSeedOff;
  vec3 q = lavaWarp(p * 0.9);
  float ero = erodedFbm(p * 3.0 + q, s, 8);
  vec2 v = volcano(p);
  vec4 shield = fbmd(p * 1.3 + q, 5);
  float h = 0.06 + shield.x * 0.1 + ero * 0.18 + v.x * 0.12 - v.y * 0.05;
  // Ash gullies down the shield slopes.
  Erosion er = erosionFilter(s, shield.yzw * (1.1 * 1.3 * 0.25), 12.0, 0.007, erosionMaxFreq(), 0.35);
  return Terrain(max(h + er.h - lavaField(s) * 0.01, 0.002), er.gully, er.ridge);
}

// Basalt, ash plains, oxidized crust, sulfur flecks; molten areas read dark red in daylight.
vec4 planetSurface(vec3 s, Terrain terrain) {
  float h = terrain.h;
  vec3 p = s * 1.1 + uSeedOff;
  vec3 q = lavaWarp(p * 0.9);
  vec3 basalt = vec3(0.035, 0.027, 0.024);
  vec3 ash = vec3(0.11, 0.095, 0.088);
  vec3 crust = vec3(0.09, 0.032, 0.02);
  vec3 sulfur = vec3(0.11, 0.10, 0.05);
  float t = fbm(p * 2.5 + q * 1.5, 5) + 0.5;
  vec3 col = mix(basalt, ash, smoothstep(0.45, 0.8, t) * 0.8);
  float zone = smoothstep(-0.02, 0.2, fbm(p * 1.6 + q * 1.2 + 11.0, 5));
  col = mix(col, crust, zone * smoothstep(0.4, 0.7, fbm(p * 12.0 + q * 2.0, 4) + 0.5) * 0.7);
  col = mix(col, sulfur, smoothstep(0.8, 0.9, fbm(p * 20.0 + 7.0, 4) + 0.5) * 0.5);
  col *= 0.75 + 0.5 * (fbm(p * 45.0, 4) + 0.5);
  col = mix(col, vec3(0.30, 0.06, 0.02), lavaField(s));
  return vec4(col, 0.0);
}

// Lava emission with uneven heat.
float planetLights(vec3 s, Terrain terrain) {
  float h = terrain.h;
  vec3 p = s * 1.1 + uSeedOff;
  return clamp(lavaField(s) * (0.55 + 0.45 * (fbm(p * 5.0 + 60.0, 4) + 0.5)), 0.0, 1.0);
}

// Wind-dragged ash streaks in patches.
float planetClouds(vec3 s) {
  vec3 w = s * 2.0 + uSeedOff;
  vec3 q = vec3(fbm(w, 4), fbm(w + vec3(5.2, 1.3, 2.8), 4), fbm(w + vec3(1.7, 9.2, 4.1), 4));
  float cover = smoothstep(0.0, 0.35, fbm(s * 1.2 + uSeedOff + 50.0, 4) + 0.4 * fbm(w * 1.5 + q, 3) + 0.15);
  float streak = fbm(vec3(s.x * 3.5, s.y * 9.0, s.z * 3.5) + q * 2.6, 7) + 0.5;
  return clamp(cover * smoothstep(0.45, 0.78, streak) * 0.7, 0.0, 1.0);
}
`;

export const VOLCANIC: PlanetRecipe = {
  id: "volcanic",
  bakeGlsl: VOLCANIC_GLSL,
  reliefScale: 0.13,
  atmosphere: {
    top: 1.08,
    rayleighHeight: 0.035,
    mieHeight: 0.016,
    rayleighDepth: [0.05, 0.06, 0.08],
    mieDepth: 0.05,
    mieG: 0.72,
  },
  clouds: { spin: 0, height: 0.007, shadow: 0.45, bump: 0.001 },
  ocean: { roughness: 0.5 },
  lights: { hex: "#ff2a08", power: 1.5, day: 0.85 },
  sunPower: 4,
  exposure: 1.4,
  axisTilt: 0.5,
};
