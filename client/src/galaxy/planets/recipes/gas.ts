// Gas giant (Bespin-style): peach and rust bands on a warped latitude, sheared streaks, small storm knots; no ring.
import type { PlanetRecipe } from "../PlanetRecipe";

const GAS_GLSL = /* glsl */ `
// Smooth featureless height: a gas giant has no surface relief.
float planetHeight(vec3 s) {
  return 0.05;
}

// Terrain without run-off erosion: height only.
Terrain planetTerrain(vec3 s) {
  return Terrain(planetHeight(s), 0.0, 0.0);
}

// Offline renders only (card art): orange-red deck of sheared fibrous streaks, bright cream filaments, dark lanes,
// mottled puffs and small curled vortices, from flow-advected stretched noise.
vec3 gasCardColor(vec3 s) {
  vec3 p = s;
  for (int i = 0; i < 26 + uLoopZero; i++) {
    vec3 hc = hashGrad(vec3(float(i), 3.0, 8.0) + floor(uSeedOff * 5.0));
    vec3 c = normalize(vec3(hc.x, hc.y * 0.8, hc.z) + 1e-4);
    float rad = mix(0.04, 0.13, fract(float(i) * 0.618));
    float t = clamp(1.0 - acos(clamp(dot(p, c), -1.0, 1.0)) / rad, 0.0, 1.0);
    p = rotateAxis(p, c, (hc.y < 0.0 ? -1.0 : 1.0) * 5.0 * t * t);
  }
  // Calm jets next to churned ones: the flow strength changes from region to region.
  float turb = mix(0.1, 1.0, smoothstep(-0.02, 0.22, fbm(s * 3.0 + uSeedOff + 9.0, 3)));
  // Many small steps along smooth divergence-free flow curl the streaks; big steps on fine noise tear them.
  for (int i = 0; i < 40 + uLoopZero; i++) {
    vec3 gA = noised(p * 7.0 + uSeedOff).yzw;
    vec3 gB = noised(p * 22.0 + uSeedOff + 3.7).yzw;
    vec3 gC = noised(p * 64.0 + uSeedOff + 8.1).yzw;
    p = normalize(p + (cross(p, gA) * 0.0009 + cross(p, gB) * 0.0007 + cross(p, gC) * 0.00026) * turb);
  }
  float lat0 = asin(clamp(p.y, -1.0, 1.0));
  p = rotateAxis(p, vec3(0.0, 1.0, 0.0), 0.5 * sin(lat0 * 7.0) + 0.3 * sin(lat0 * 17.0));
  float lat = asin(clamp(p.y, -1.0, 1.0));
  vec3 o = uSeedOff;
  float broad = fbm(vec3(p.x * 0.5, lat * 5.0, p.z * 0.5) + o, 4) + 0.5;
  float mid = fbm(vec3(p.x * 1.6, lat * 28.0, p.z * 1.6) + o + 2.1, 5) + 0.5;
  float fine = fbm(vec3(p.x * 6.0, lat * 120.0, p.z * 6.0) + o + 5.3, 5) + 0.5;
  float fiber = fbm(vec3(p.x * 20.0, lat * 380.0, p.z * 20.0) + o + 7.7, 4) + 0.5;
  // Bright filaments are the thin zero crossings of two stretched noises, gathered in patches.
  float ridgeA = pow(1.0 - min(abs(fbm(vec3(p.x * 4.0, lat * 52.0, p.z * 4.0) + o + 11.0, 5)) * 9.0, 1.0), 2.0);
  float ridgeB = pow(1.0 - min(abs(fbm(vec3(p.x * 11.0, lat * 150.0, p.z * 11.0) + o + 17.0, 4)) * 10.0, 1.0), 2.0);
  float gather = smoothstep(0.5, 0.8, fbm(p * 2.2 + o + 31.0, 4) + 0.5);
  // Dark lanes thread the calm belts; mottled convective puffs break up the churned ones; belts differ in hue.
  float lane = pow(1.0 - min(abs(fbm(vec3(p.x * 6.0, lat * 80.0, p.z * 6.0) + o + 23.0, 5)) * 8.0, 1.0), 2.0);
  float puffs = fbm(vec3(p.x * 34.0, lat * 100.0, p.z * 34.0) + o + 41.0, 5) + 0.5;
  float zone = fbm(vec3(p.x * 0.3, lat * 11.0, p.z * 0.3) + o + 51.0, 4) + 0.5;
  vec3 deep = vec3(0.34, 0.07, 0.03);
  vec3 red = vec3(0.5, 0.13, 0.04);
  vec3 orange = vec3(0.66, 0.25, 0.07);
  vec3 amber = vec3(0.8, 0.42, 0.13);
  vec3 cream = vec3(1.0, 0.74, 0.32);
  vec3 col = mix(red, orange, smoothstep(0.3, 0.7, broad));
  col = mix(col, vec3(0.27, 0.05, 0.035), smoothstep(0.6, 0.8, zone) * 0.45);
  col = mix(col, vec3(0.8, 0.5, 0.27), smoothstep(0.4, 0.2, zone) * 0.3);
  col = mix(col, deep, smoothstep(0.5, 0.8, mid) * 0.6);
  col = mix(col, amber, smoothstep(0.5, 0.85, fine) * (0.35 + 0.5 * gather));
  col *= 0.72 + 0.56 * fiber;
  col *= 1.0 + 0.3 * (smoothstep(0.35, 0.75, puffs) - 0.5) * turb;
  col = mix(col, deep * 0.8, lane * (1.0 - gather) * 0.45);
  return mix(col, cream, clamp(ridgeA * (0.12 + 0.88 * gather) + ridgeB * 0.6 * gather, 0.0, 1.0) * 0.85);
}

// Cloud-top colour: fbm bands on a noise-warped latitude, jet shear that tilts eddies into streaks, small vortices.
vec4 planetSurface(vec3 s, Terrain terrain) {
  float h = terrain.h;
  if (uOctaveBoost > 0) return vec4(gasCardColor(s), 0.0);
  vec3 p = s;
  for (int i = 0; i < 5 + uLoopZero; i++) {
    vec3 hc = hashGrad(vec3(float(i), 7.0, 1.0) + floor(uSeedOff * 5.0));
    vec3 c = normalize(vec3(hc.x, hc.y * 0.6, hc.z));
    float t = clamp(1.0 - acos(clamp(dot(s, c), -1.0, 1.0)) / 0.09, 0.0, 1.0);
    p = rotateAxis(p, c, (hc.y < 0.0 ? -1.0 : 1.0) * 2.6 * t * t);
  }
  float lat0 = asin(clamp(p.y, -1.0, 1.0));
  p = rotateAxis(p, vec3(0.0, 1.0, 0.0), 0.5 * sin(lat0 * 7.0) + 0.3 * sin(lat0 * 17.0));
  vec3 w = vec3(p.x * 2.0, p.y * 5.0, p.z * 2.0) + uSeedOff;
  vec3 q = vec3(fbm(w, 4), fbm(w + vec3(5.2, 1.3, 2.8), 4), 0.0);
  float lat = asin(clamp(p.y, -1.0, 1.0));
  float latW = lat + q.x * 0.3 + q.y * 0.12;
  float broad = fbm(vec3(latW * 4.5, p.x * 0.4, p.z * 0.4) + uSeedOff, 5) + 0.5;
  float mid = fbm(vec3(latW * 13.0, p.x * 0.9, p.z * 0.9) + 2.1, 5) + 0.5;
  float streak = fbm(vec3(p.x * 4.0, latW * 42.0, p.z * 4.0) + vec3(q.xy, 0.0) * 2.0, 6) + 0.5;
  float knot = fbm(p * 9.0 + vec3(q.xy, 0.0) * 3.0, 5) + 0.5;
  vec3 peach = vec3(0.58, 0.25, 0.09);
  vec3 salmon = vec3(0.45, 0.16, 0.05);
  vec3 rust = vec3(0.24, 0.07, 0.03);
  vec3 cream = vec3(0.62, 0.36, 0.19);
  float polar = smoothstep(0.95, 1.35, abs(lat));
  float bandMix = mix(smoothstep(0.32, 0.7, broad), 0.5, polar);
  vec3 col = mix(salmon, peach, bandMix);
  col = mix(col, rust, smoothstep(0.55, 0.8, mid) * 0.45 * (1.0 - polar));
  col = mix(col, cream, smoothstep(0.6, 0.85, streak) * 0.5);
  col = mix(col, rust, smoothstep(0.66, 0.86, knot) * smoothstep(0.4, 0.7, mid) * 0.35);
  col *= 0.9 + 0.2 * (fbm(vec3(p.x * 16.0, latW * 70.0, p.z * 16.0), 3) + 0.5);
  return vec4(col, 0.0);
}

// No emission.
float planetLights(vec3 s, Terrain terrain) {
  float h = terrain.h;
  return 0.0;
}

// Haze only; the bands are the cloud deck.
float planetClouds(vec3 s) {
  return 0.0;
}
`;

export const GAS: PlanetRecipe = {
  id: "gas",
  bakeGlsl: GAS_GLSL,
  reliefScale: 0,
  atmosphere: {
    top: 1.05,
    rayleighHeight: 0.03,
    mieHeight: 0.012,
    rayleighDepth: [0.1, 0.055, 0.03],
    mieDepth: 0.05,
    mieG: 0.7,
  },
  clouds: { spin: 0, height: 0.004, shadow: 0, bump: 0 },
  ocean: { roughness: 0.5 },
  lights: { hex: "#000000", power: 0 },
  sunPower: 4,
  exposure: 1.4,
  axisTilt: 0.55,
};
