// City world (Coruscant-style): dark umber sprawl under bold glowing gold ring networks, spokes and skylanes, white cloud swirls.
import type { PlanetRecipe } from "../PlanetRecipe";

const CITY_GLSL = /* glsl */ `
const float TAU = 6.2831853;
const int LANES = 22;

// Anti-aliased line of half-width w at distance x, px wide filter.
float cityLine(float x, float w, float px) {
  return 1.0 - smoothstep(w, w + px, abs(x));
}

// Ringed districts at one grid scale: arcs, bold outer ring, spokes, core. Returns line strength 0..1.
float cityHubs(vec3 s, float freq, float share, float px) {
  vec3 p = s * freq + uSeedOff * 3.0;
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 t1;
  vec3 t2;
  tangentFrame(s, t1, t2);
  float pxc = px * freq;
  float best = 0.0;
  for (int z = -1; z <= LOOP_ONE; z++) {
    for (int y = -1; y <= LOOP_ONE; y++) {
      for (int x = -1; x <= LOOP_ONE; x++) {
        vec3 g = vec3(float(x), float(y), float(z));
        float id = hashCell(i + g);
        if (fract(id * 7.31) > share) continue;
        vec3 r = g + hashGrad(i + g) * 0.35 + 0.5 - f;
        vec3 rt = r - s * dot(r, s);
        float R = mix(0.22, 0.42, fract(id * 13.7));
        float d = length(rt) / R;
        if (d > 2.6) continue;
        float pxd = pxc / R;
        float a = atan(dot(rt, t2), dot(rt, t1));
        float n = floor(mix(2.0, 5.99, fract(id * 5.3)));
        float lines = cityLine(d - 1.0, 0.045, pxd);
        for (int k = 1; k < 6 + uLoopZero; k++) {
          float fk = float(k);
          if (fk >= n) break;
          float rk = pow(fk / n, 0.85);
          float arc = step(0.22, fract(a / TAU * (2.0 + fk) + id * fk * 3.7));
          lines = max(lines, cityLine(d - rk, 0.026, pxd) * arc * 0.85);
        }
        float spokes = floor(mix(3.0, 9.0, fract(id * 3.1)));
        float sa = abs(fract(a / TAU * spokes + id * 2.3) - 0.5) / spokes * TAU * d;
        float reach = mix(1.0, 2.6, step(0.55, fract(id * 17.9 + floor(a / TAU * spokes + id * 2.3) * 0.37)));
        lines = max(lines, cityLine(sa, 0.022, pxd) * smoothstep(0.1, 0.18, d) * smoothstep(reach, reach - 0.15, d) * 0.8);
        lines = max(lines, smoothstep(0.09, 0.04, d) * 0.9);
        lines += smoothstep(0.35, 0.0, abs(d - 1.0)) * 0.12;
        best = max(best, lines);
      }
    }
  }
  return best;
}

// Great-circle skylanes broken into segments.
float citySkylanes(vec3 s, float px) {
  float best = 0.0;
  for (int k = 0; k < LANES + uLoopZero; k++) {
    vec3 n = normalize(hashGrad(vec3(float(k), 9.0, 2.0) + floor(uSeedOff * 5.0)) + 1e-4);
    float seg = smoothstep(0.05, 0.15, fbm(s * 1.7 + float(k) * 7.3, 3));
    float w = mix(0.0016, 0.004, fract(float(k) * 0.618));
    best = max(best, cityLine(dot(s, n), w, px) * seg * mix(0.5, 1.0, fract(float(k) * 0.37)));
  }
  return best;
}

// Combined district and lane pattern at this bake's texel size.
float cityPattern(vec3 s) {
  float px = 2.0 / uSize;
  float hubs = max(cityHubs(s, 1.7, 0.2, px), cityHubs(s, 4.0, 0.06, px) * 0.75);
  hubs = max(hubs, cityHubs(s, 9.0, 0.035, px) * 0.4);
  return clamp(max(hubs, citySkylanes(s, px) * 0.75), 0.0, 1.0);
}

// Nearly flat crust with block-scale grain.
float planetHeight(vec3 s) {
  vec3 p = s * 1.1 + uSeedOff;
  return 0.02 + fbm(p * 40.0, 4) * 0.012 + fbm(p * 6.0, 3) * 0.01;
}

// Terrain without run-off erosion: height only.
Terrain planetTerrain(vec3 s) {
  return Terrain(planetHeight(s), 0.0, 0.0);
}

// Dense sprawl albedo (linear): dark umber districts with soft block grain, bold gold ring networks that read from far away.
vec4 planetSurface(vec3 s, Terrain terrain) {
  float h = terrain.h;
  vec3 p = s * 1.1 + uSeedOff;
  vec3 umber = vec3(0.075, 0.052, 0.04);
  vec3 rust = vec3(0.13, 0.075, 0.05);
  vec3 ash = vec3(0.12, 0.11, 0.105);
  vec3 gold = vec3(0.55, 0.3, 0.12);
  // Large districts carry the contrast; fine grain stays soft so it never averages the disc to grey.
  float district = fbm(p * 2.0 + 5.0, 5) + 0.5;
  vec3 col = mix(umber, rust, smoothstep(0.45, 0.8, district));
  col = mix(col, ash, smoothstep(0.55, 0.85, fbm(p * 3.5 + 11.0, 4) + 0.5) * 0.5);
  float roofs = mix(0.9, 1.1, worley(p * 45.0).y);
  roofs *= mix(0.88, 1.12, worley(p * 110.0).y);
  roofs *= mix(0.88, 1.12, worley(p * 240.0).y);
  col *= roofs * (0.9 + 0.2 * (fbm(p * 90.0, 3) + 0.5));
  col = mix(col, gold, cityPattern(s) * 0.55);
  col = mix(col, vec3(0.42, 0.42, 0.45), smoothstep(0.93, 0.99, abs(s.y) + fbm(p * 5.0, 3) * 0.04) * 0.6);
  return vec4(col, 0.0);
}

// Night glow: faint haze and sparse specks clustered by district, the ring pattern only a dim trace.
float planetLights(vec3 s, Terrain terrain) {
  float h = terrain.h;
  vec3 p = s * 1.1 + uSeedOff;
  float density = smoothstep(0.35, 0.75, fbm(p * 3.0 + 40.0, 4) + 0.5);
  vec2 c = worley(p * 90.0);
  float speck = smoothstep(0.25, 0.0, c.x) * step(0.45, c.y);
  float haze = 0.04 + 0.08 * smoothstep(0.45, 0.85, fbm(p * 60.0, 3) + 0.5);
  return clamp((haze + speck * 0.6) * (0.25 + 0.75 * density) + cityPattern(s) * 0.5, 0.0, 1.0);
}

// Sparse swirled cloud wisps over the sprawl.
float planetClouds(vec3 s) {
  vec3 w = s * 2.6 + uSeedOff;
  vec3 q = vec3(fbm(w, 4), fbm(w + vec3(5.2, 1.3, 2.8), 4), fbm(w + vec3(1.7, 9.2, 4.1), 4));
  float base = fbm(w * 1.3 + q * 1.6, 7);
  float band = fbm(vec3(s.x * 3.0, s.y * 10.0, s.z * 3.0) + q * 2.0, 5);
  float dens = smoothstep(0.02, 0.24, base + band * 0.35 - 0.14);
  dens *= 0.7 + 0.3 * (fbm(w * 12.0 + q * 3.0, 4) + 0.5);
  return clamp(dens, 0.0, 1.0);
}
`;

export const CITY: PlanetRecipe = {
  id: "city",
  bakeGlsl: CITY_GLSL,
  reliefScale: 0.06,
  atmosphere: {
    top: 1.1,
    rayleighHeight: 0.02,
    mieHeight: 0.008,
    rayleighDepth: [0.045, 0.07, 0.13],
    mieDepth: 0.06,
    mieG: 0.74,
  },
  clouds: { spin: 0, height: 0.008, shadow: 0.5, bump: 0.001, opacity: 0.62 },
  ocean: { roughness: 0.5 },
  // Gold networks glow on the day side too, like Coruscant seen from orbit.
  lights: { hex: "#ff8f3a", power: 0.85, day: 0.2 },
  sunPower: 4,
  exposure: 1.4,
  axisTilt: 0.5,
};
