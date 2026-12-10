// Gas giant (Bespin-style): orange-red deck of sheared fibrous streaks, cream filaments, dark lanes and curled vortices; no ring.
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

// Cloud-top colour: orange-red deck of sheared fibrous streaks, bright cream filaments, dark lanes, mottled puffs
// and small curled vortices, from flow-advected stretched noise. Detail finer than the bake's texels is left out.
vec3 gasColor(vec3 s) {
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
  float mid = fbmFit(vec3(p.x * 1.6, lat * 28.0, p.z * 1.6) + o + 2.1, 5, 28.0) + 0.5;
  float fine = fbmFit(vec3(p.x * 6.0, lat * 120.0, p.z * 6.0) + o + 5.3, 5, 120.0) + 0.5;
  float fiber = fbmFit(vec3(p.x * 20.0, lat * 380.0, p.z * 20.0) + o + 7.7, 4, 380.0) + 0.5;
  // Bright filaments are the thin zero crossings of two stretched noises, gathered in patches; each fades where
  // it would be thinner than a texel.
  float ridgeA = pow(1.0 - min(abs(fbmFit(vec3(p.x * 4.0, lat * 52.0, p.z * 4.0) + o + 11.0, 5, 52.0)) * 9.0, 1.0), 2.0)
    * detailFade(140.0);
  float ridgeB = pow(1.0 - min(abs(fbmFit(vec3(p.x * 11.0, lat * 150.0, p.z * 11.0) + o + 17.0, 4, 150.0)) * 10.0, 1.0), 2.0)
    * detailFade(450.0);
  float gather = smoothstep(0.5, 0.8, fbm(p * 2.2 + o + 31.0, 4) + 0.5);
  // Dark lanes thread the calm belts; mottled convective puffs break up the churned ones; belts differ in hue.
  float lane = pow(1.0 - min(abs(fbmFit(vec3(p.x * 6.0, lat * 80.0, p.z * 6.0) + o + 23.0, 5, 80.0)) * 8.0, 1.0), 2.0)
    * detailFade(190.0);
  float puffs = fbmFit(vec3(p.x * 34.0, lat * 100.0, p.z * 34.0) + o + 41.0, 5, 100.0) + 0.5;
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

// The cloud deck is the whole surface; no water.
vec4 planetSurface(vec3 s, Terrain terrain) {
  float h = terrain.h;
  return vec4(gasColor(s), 0.0);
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
  // Thin limb haze, so the deck's streaks stay crisp to the edge.
  atmosphere: {
    top: 1.03,
    rayleighHeight: 0.012,
    mieHeight: 0.006,
    rayleighDepth: [0.012, 0.028, 0.06],
    mieDepth: 0.02,
    mieG: 0.7,
  },
  clouds: { spin: 0, height: 0.004, shadow: 0, bump: 0 },
  ocean: { roughness: 0.5 },
  lights: { hex: "#000000", power: 0 },
  sunPower: 4,
  exposure: 1.4,
  axisTilt: 0.55,
};
