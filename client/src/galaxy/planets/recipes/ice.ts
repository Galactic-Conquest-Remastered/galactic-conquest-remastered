// Ice world (Hoth-style): planet-wide ice sheet, blue crevasse and meltwater veins, flow streaks, thin haze.
import type { PlanetRecipe } from "../PlanetRecipe";

const ICE_GLSL = /* glsl */ `
// Low-frequency warp field shared by height and ice tones.
vec3 iceWarp(vec3 p) {
  return vec3(
    fbm(p + vec3(1.3, 7.1, 2.9), 4),
    fbm(p + vec3(5.2, 1.7, 8.3), 4),
    fbm(p + vec3(9.1, 3.4, 6.6), 4));
}

// Exposed blue ice 0..1: broken crevasse veins and dendritic melt patches inside fracture zones.
float blueIce(vec3 s) {
  vec3 p = s * 1.1 + uSeedOff;
  vec3 q = iceWarp(p * 0.9);
  float zone = smoothstep(-0.08, 0.16, fbm(p * 1.5 + q * 1.3 + 21.0, 5));
  float broken = smoothstep(0.38, 0.62, fbm(p * 24.0 + q * 3.0, 5) + 0.5);
  float r1 = 1.0 - abs(gnoise(p * 7.0 + q * 3.0));
  float r2 = 1.0 - abs(gnoise(p * 17.0 + q * 4.0 + 3.0));
  float veins = max(smoothstep(0.94, 0.99, r1), smoothstep(0.93, 0.988, r2) * 0.75) * broken;
  float melt = smoothstep(0.55, 0.74, fbm(vec3(p.x, p.y * 2.5, p.z) * 12.0 + q * 4.0, 6) + 0.5 + fbm(p * 3.0 + 5.0, 3) * 0.3);
  return clamp((veins + melt) * zone, 0.0, 1.0);
}

// Directional flow lineations across the sheet.
float iceStreaks(vec3 p, vec3 q) {
  return fbm(vec3(p.x * 6.0, p.y * 38.0, p.z * 6.0) + q * 2.0, 5) + 0.5;
}

// Elevation: broad ice domes, soft pressure ridges, flow lineations, crevasse cuts.
Terrain planetTerrain(vec3 s) {
  vec3 p = s * 1.1 + uSeedOff;
  vec3 q = iceWarp(p * 0.9);
  vec4 sheet = fbmd(p * 1.2 + q, 5);
  float h = 0.06 + sheet.x * 0.08 + erodedFbm(p * 4.0 + q, s, 6) * 0.05;
  h += pow(1.0 - abs(gnoise(p * 5.0 + q * 2.0)), 3.0) * 0.008;
  h += (iceStreaks(p, q) - 0.5) * 0.012;
  // Shallow glacial troughs down the ice sheet's slopes.
  Erosion er = erosionFilter(s, sheet.yzw * (1.1 * 1.2 * 0.08), 10.0, 0.004, erosionMaxFreq(), 0.3);
  return Terrain(max(h + er.h - blueIce(s) * 0.012, 0.002), er.gully, er.ridge);
}

// Snow, old grey-blue ice, exposed blue ice.
vec4 planetSurface(vec3 s, Terrain terrain) {
  float h = terrain.h;
  vec3 p = s * 1.1 + uSeedOff;
  vec3 q = iceWarp(p * 0.9);
  vec3 snow = vec3(0.68, 0.76, 0.82);
  vec3 old = vec3(0.46, 0.56, 0.64);
  vec3 deep = vec3(0.08, 0.32, 0.58);
  float t = fbm(p * 2.2 + q * 1.4, 5) + 0.5;
  vec3 col = mix(snow, old, smoothstep(0.55, 0.85, t) * 0.5);
  col *= 0.9 + 0.12 * iceStreaks(p, q);
  float zone = smoothstep(-0.08, 0.16, fbm(p * 1.5 + q * 1.3 + 21.0, 5));
  float haze = zone * smoothstep(0.4, 0.72, fbm(vec3(p.x, p.y * 2.5, p.z) * 12.0 + q * 4.0, 6) + 0.5);
  col = mix(col, vec3(0.36, 0.54, 0.70), haze * 0.45);
  float b = blueIce(s);
  col = mix(col, mix(old, deep, smoothstep(0.3, 0.9, b)), b);
  col *= 0.92 + 0.16 * (fbm(p * 45.0, 4) + 0.5);
  return vec4(col, b * 0.25);
}

// A few buried outposts.
float planetLights(vec3 s, Terrain terrain) {
  float h = terrain.h;
  vec3 p = s * 1.1 + uSeedOff;
  vec2 c = worley(p * 60.0);
  return clamp(smoothstep(0.2, 0.0, c.x) * step(0.93, c.y) * smoothstep(0.85, 0.4, abs(s.y)), 0.0, 1.0);
}

// Thin wind-blown haze and ice-crystal streaks.
float planetClouds(vec3 s) {
  vec3 w = s * 2.0 + uSeedOff;
  vec3 q = vec3(fbm(w, 4), fbm(w + vec3(5.2, 1.3, 2.8), 4), fbm(w + vec3(1.7, 9.2, 4.1), 4));
  float cover = smoothstep(0.05, 0.4, fbm(s * 1.3 + uSeedOff + 50.0, 4) + 0.4 * fbm(w * 1.5 + q, 3) + 0.1);
  float streak = fbm(vec3(s.x * 4.0, s.y * 12.0, s.z * 4.0) + q * 2.4, 6) + 0.5;
  return clamp(cover * smoothstep(0.45, 0.8, streak) * 0.55, 0.0, 1.0);
}
`;

export const ICE: PlanetRecipe = {
  id: "ice",
  bakeGlsl: ICE_GLSL,
  reliefScale: 0.14,
  atmosphere: {
    top: 1.09,
    rayleighHeight: 0.02,
    mieHeight: 0.007,
    rayleighDepth: [0.04, 0.09, 0.22],
    mieDepth: 0.03,
    mieG: 0.76,
  },
  clouds: { spin: 0, height: 0.006, shadow: 0.3, bump: 0.0007 },
  ocean: { roughness: 0.3 },
  lights: { hex: "#cfe4ff", power: 0.25 },
  sunPower: 4,
  exposure: 1.3,
  axisTilt: 0.5,
};
