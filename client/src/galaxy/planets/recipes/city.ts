// City world (Coruscant-style): dark umber sprawl under bold glowing gold ring networks, spokes and skylanes, soft wisp clouds.
import { EARTH_CLOUDS_GLSL } from "../glsl/earthClouds";
import type { PlanetRecipe } from "../PlanetRecipe";

const CITY_GLSL = /* glsl */ `
${EARTH_CLOUDS_GLSL}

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

// Grain of the light strokes 0..1: lit and dim stretches, gaps and flickering specks, so lines read as built-up light.
float cityLineTexture(vec3 s) {
  vec3 q = s * 1.1 + uSeedOff;
  float stretch = mix(0.35, 1.0, smoothstep(0.25, 0.75, fbm(q * 60.0 + 17.0, 3) + 0.5));
  float flicker = mix(0.55, 1.0, smoothstep(0.2, 0.8, fbmFit(q * 160.0 + 3.0, 3, 160.0) + 0.5));
  vec2 c = worley(q * 300.0);
  // A bake too coarse for the gaps gets their mean (0.82, measured), so sharp and map bakes match in brightness.
  float gaps = mix(0.82, mix(0.45, 1.15, step(0.3, c.y)) * mix(1.25, 0.85, smoothstep(0.0, 0.4, c.x)), detailFade(300.0));
  return clamp(stretch * flicker * gaps, 0.0, 1.0);
}

// Combined district and lane pattern at this bake's texel size.
float cityPattern(vec3 s) {
  float px = 2.0 / uSize;
  float hubs = max(cityHubs(s, 1.7, 0.2, px), cityHubs(s, 4.0, 0.06, px) * 0.75);
  hubs = max(hubs, cityHubs(s, 9.0, 0.035, px) * 0.4);
  float lines = clamp(max(hubs, citySkylanes(s, px) * 0.75), 0.0, 1.0);
  return lines * cityLineTexture(s);
}

// Offline renders only (card art, after Coruscant concept art): hub count of the thin ring network.
const int CARD_HUBS = 220;

// Faint unlit ring marks packed between the hubs.
const int CARD_MARKS = 560;

// Point k of count on a Fibonacci lattice, pushed off its slot by jitter; salt picks the jitter set.
vec3 cardLattice(int k, int count, float jitter, float salt) {
  float fk = float(k) + 0.5;
  float y = 1.0 - 2.0 * fk / float(count);
  float r = sqrt(max(1.0 - y * y, 0.0));
  float a = fk * 2.39996323;
  return normalize(vec3(cos(a) * r, y, sin(a) * r) + hashGrad(vec3(float(k), salt, 6.0) + floor(uSeedOff * 5.0)) * jitter);
}

// Unit position of card hub k; on the lattice, hubs 8, 13, 21 and 34 indices apart sit side by side.
vec3 cardHub(int k) {
  return cardLattice(k, CARD_HUBS, 0.07, 4.0);
}

// Thin line from hub c to hub b along their great circle: x = line, y = soft corridor around it.
vec2 cardLink(vec3 s, vec3 c, vec3 b, float px) {
  vec3 n = normalize(cross(c, b));
  float dl = abs(dot(s, n));
  if (dl > 0.03) return vec2(0.0);
  float inside = step(0.0, dot(cross(c, s), n)) * step(0.0, dot(cross(s, b), n));
  return vec2(cityLine(dl, 0.00045, px), smoothstep(0.03, 0.0, dl)) * inside;
}

// Card ring network: x = glowing lines (broken rings, ticks, spokes, hub-to-hub links), y = where light crowds gather.
vec2 cardNetwork(vec3 s) {
  float px = 2.0 / uSize;
  vec3 seed = floor(uSeedOff * 5.0);
  float glow = 0.0;
  float crowd = 0.0;
  for (int k = 0; k < CARD_HUBS + uLoopZero; k++) {
    vec3 c = cardHub(k);
    float hk = hashCell(vec3(float(k), 2.0, 9.0) + seed);
    float bright = mix(0.2, 1.0, pow(fract(hk * 13.7), 1.6));
    float cd = dot(s, c);
    if (cd < 0.8) continue;
    // Links to the lattice neighbours; each fades in and out along its length.
    for (int j = 0; j < 4 + uLoopZero; j++) {
      int step_ = j == 0 ? 8 : (j == 1 ? 13 : (j == 2 ? 21 : 34));
      float hl = fract(hk * (3.1 + float(j) * 7.7));
      if (k + step_ >= CARD_HUBS || hl > (j == 0 || j == 3 ? 0.14 : 0.4)) continue;
      vec2 link = cardLink(s, c, cardHub(k + step_), px);
      float fade = smoothstep(-0.12, 0.02, fbm(s * 7.0 + float(k * 4 + j) * 3.3, 3));
      glow = max(glow, link.x * mix(0.25, 0.75, fract(hl * 9.0)) * (0.15 + 0.85 * fade));
      crowd = max(crowd, link.y * 0.45 * fade);
    }
    float R = mix(0.014, 0.12, pow(fract(hk * 7.31), 2.4));
    float ang = acos(clamp(cd, -1.0, 1.0));
    float d = ang / R;
    if (d > 2.6) continue;
    vec3 u1;
    vec3 u2;
    tangentFrame(c, u1, u2);
    float a = atan(dot(s, u2), dot(s, u1)) / TAU + 0.5;
    float w = mix(0.0003, 0.0006, bright);
    float lines = 0.0;
    float n = floor(mix(2.0, 6.99, fract(hk * 29.3)));
    for (int j = 1; j < 7 + uLoopZero; j++) {
      float fj = float(j);
      if (fj > n) break;
      float hj = fract(hk * (17.0 + fj * 5.3));
      float rj = fj / n;
      // Each ring is a few arcs with gaps; some rings are rows of short dashes.
      float arc = step(mix(0.08, 0.5, fract(hj * 9.1)), fract(a * floor(mix(2.0, 7.0, fract(hj * 3.7))) + hj));
      float dash = hj > 0.72 ? step(0.45, fract(a * floor(rj * R * 700.0 + 6.0))) : 1.0;
      float strength = fj == n ? 1.0 : mix(0.35, 0.95, hj);
      lines = max(lines, cityLine((d - rj) * R, w, px) * arc * dash * strength);
      // Some rings carry a second, fainter stroke just inside, broken differently.
      float twin = step(0.5, hj) * step(0.3, fract(a * 3.0 + hj * 7.0));
      lines = max(lines, cityLine((d - rj) * R + 0.0012, w * 0.7, px) * twin * 0.4);
    }
    // Fine radial hatching fills one inner band of some hubs.
    float band = 1.0 + floor(fract(hk * 61.7) * (n - 1.0));
    float hatchN = floor(R * 1500.0 + 24.0);
    float ha = abs(fract(a * hatchN) - 0.5) / hatchN * TAU * ang;
    float hatchBand = step(band / n, d) * step(d, (band + 1.0) / n) * step(0.55, fract(hk * 83.1)) * step(0.35, fract(a * 2.0 + hk * 3.0));
    // Hatching stops where its strokes would crowd into a solid fill.
    lines = max(lines, cityLine(ha, w * 0.6, px) * hatchBand * smoothstep(0.0009, 0.0018, TAU * ang / hatchN) * 0.3);
    // Tick marks between the two outer rings.
    float ticks = floor(R * 500.0 + 8.0);
    float ta = abs(fract(a * ticks) - 0.5) / ticks * TAU * ang;
    float tickBand = smoothstep(1.0 - 1.0 / n, 1.0 - 0.6 / n, d) * smoothstep(1.0, 0.985, d);
    lines = max(lines, cityLine(ta, w * 0.8, px) * tickBand * step(0.7, fract(hk * 41.3)) * step(0.4, fract(a * 3.0 + hk * 5.0)) * 0.5);
    // Spokes; some run on past the outer ring.
    float spokes = floor(mix(2.0, 6.99, fract(hk * 3.1)));
    float sid = floor(a * spokes + hk * 2.3);
    float sa = abs(fract(a * spokes + hk * 2.3) - 0.5) / spokes * TAU * ang;
    float reach = mix(1.0, 2.5, step(0.6, fract(hk * 17.9 + sid * 0.37)));
    lines = max(lines, cityLine(sa, w, px) * smoothstep(0.08, 0.16, d) * smoothstep(reach, reach - 0.1, d) * 0.85);
    lines = max(lines, smoothstep(0.0022, 0.0012, ang));
    // Strokes dim and brighten along their length, with a soft halo on the outer ring.
    lines *= mix(0.55, 1.0, smoothstep(-0.12, 0.06, fbm(s * 45.0 + hk * 31.0, 3)));
    lines = max(lines, exp(-abs(d - 1.0) * R / 0.003) * 0.1);
    glow = max(glow, lines * bright);
    crowd = max(crowd, smoothstep(1.9, 0.5, d) * mix(0.3, 1.0, fract(hk * 57.1)));
  }
  return vec2(glow, crowd);
}

// Card ring marks: small faint dials (full rings, hatching, cross hairs) that fill the ground between the hubs.
float cardMarks(vec3 s) {
  float px = 2.0 / uSize;
  vec3 seed = floor(uSeedOff * 5.0);
  float best = 0.0;
  for (int k = 0; k < CARD_MARKS + uLoopZero; k++) {
    vec3 c = cardLattice(k, CARD_MARKS, 0.1, 5.0);
    float cd = dot(s, c);
    if (cd < 0.9965) continue;
    float hk = hashCell(vec3(float(k), 6.0, 1.0) + seed);
    float R = mix(0.01, 0.045, pow(fract(hk * 7.31), 1.8));
    float ang = acos(clamp(cd, -1.0, 1.0));
    float d = ang / R;
    if (d > 1.7) continue;
    vec3 u1;
    vec3 u2;
    tangentFrame(c, u1, u2);
    float a = atan(dot(s, u2), dot(s, u1)) / TAU + 0.5;
    float n = floor(mix(2.0, 5.99, fract(hk * 29.3)));
    float lines = 0.0;
    for (int j = 1; j < 6 + uLoopZero; j++) {
      float fj = float(j);
      if (fj > n) break;
      float hj = fract(hk * (17.0 + fj * 5.3));
      float arc = step(mix(0.0, 0.3, fract(hj * 9.1)), fract(a * floor(mix(1.0, 4.0, fract(hj * 3.7))) + hj));
      lines = max(lines, cityLine((d - fj / n) * R, 0.00026, px) * arc * mix(0.5, 1.0, hj));
    }
    float hatchN = floor(R * 1800.0 + 16.0);
    float ha = abs(fract(a * hatchN) - 0.5) / hatchN * TAU * ang;
    lines = max(lines, cityLine(ha, 0.0002, px) * step(1.0 - 1.0 / n, d) * step(d, 1.0) * step(0.5, fract(hk * 41.3))
      * smoothstep(0.0008, 0.0016, TAU * ang / hatchN) * 0.5);
    float cross_ = floor(mix(2.0, 4.99, fract(hk * 3.1)));
    float ca = abs(fract(a * cross_ + hk) - 0.5) / cross_ * TAU * ang;
    lines = max(lines, cityLine(ca, 0.00024, px) * smoothstep(0.1, 0.2, d) * smoothstep(1.6, 1.4, d) * 0.6);
    best = max(best, lines * mix(0.25, 1.0, fract(hk * 57.1)));
  }
  return best;
}

// Card skylanes: a few hair-thin great circles that cross the whole disc, fading in and out.
float cardLanes(vec3 s) {
  float px = 2.0 / uSize;
  vec3 seed = floor(uSeedOff * 5.0);
  float best = 0.0;
  for (int k = 0; k < 18 + uLoopZero; k++) {
    vec3 n = normalize(hashGrad(vec3(float(k), 12.0, 4.0) + seed) + 1e-4);
    float seg = smoothstep(0.02, 0.12, fbm(s * 2.3 + float(k) * 5.1, 3));
    best = max(best, cityLine(dot(s, n), 0.0003, px) * seg * mix(0.25, 0.7, fract(float(k) * 0.618)));
  }
  return best;
}

// Card art light specks: tiny warm dots packed where the crowd mask is high, in ragged clumps.
float cardSpecks(vec3 s, float crowd) {
  vec3 p = s * 1.1 + uSeedOff;
  float clump = smoothstep(0.42, 0.7, fbm(p * 16.0 + 70.0, 4) + 0.5) * crowd
    + smoothstep(0.62, 0.8, fbm(p * 6.0 + 23.0, 4) + 0.5) * 0.5;
  vec2 a = worley(p * 330.0);
  vec2 b = worley(p * 760.0);
  float dots = smoothstep(0.4, 0.15, a.x) * step(0.45, a.y) + smoothstep(0.4, 0.15, b.x) * step(0.35, b.y);
  return clamp(dots * clamp(clump, 0.0, 1.0), 0.0, 1.0);
}

// Card art city blocks: x = tone of the plates at three scales, y = the canyon seams between them (1 in a seam).
vec2 cardBlocks(vec3 p) {
  vec2 b1 = worleyEdge(p * 60.0);
  vec2 b2 = worleyEdge(p * 190.0);
  vec2 b3 = worleyEdge(p * 520.0);
  float tone = mix(0.86, 1.14, b1.y) * mix(0.84, 1.16, b2.y) * mix(0.8, 1.2, b3.y);
  float seams = max(smoothstep(0.04, 0.0, b1.x) * 0.6, smoothstep(0.06, 0.0, b2.x) * 0.5);
  return vec2(tone, seams);
}

// Card art albedo: near-black brown sprawl built from block plates and canyon seams, warm and slate districts,
// faint ring marks, the gold line network and red-orange speck crowds that show in sunlight too.
vec3 cityCardSurface(vec3 s) {
  vec3 p = s * 1.1 + uSeedOff;
  float district = fbm(p * 2.0 + 5.0, 5) + 0.5;
  vec3 col = mix(vec3(0.05, 0.032, 0.025), vec3(0.085, 0.05, 0.034), smoothstep(0.4, 0.8, district));
  col = mix(col, vec3(0.045, 0.05, 0.065), smoothstep(0.55, 0.85, fbm(p * 3.5 + 11.0, 4) + 0.5) * 0.5);
  col = mix(col, vec3(0.12, 0.075, 0.035), smoothstep(0.58, 0.85, fbm(p * 1.3 + 21.0, 4) + 0.5) * 0.5);
  vec2 blocks = cardBlocks(p);
  col *= blocks.x * mix(0.8, 1.2, worley(p * 1000.0).y) * (0.85 + 0.3 * (fbm(p * 60.0, 4) + 0.5));
  col *= 1.0 - 0.4 * blocks.y;
  // Street grid, turned per district: superblocks and blocks each take their own tone, streets run dark between.
  vec2 cell = worley(s * 26.0 + uSeedOff);
  vec3 e1 = normalize(hashGrad(vec3(cell.y * 911.0, 1.0, 5.0)) + 1e-4);
  vec3 e2 = normalize(cross(e1, normalize(hashGrad(vec3(cell.y * 577.0, 8.0, 2.0)) + 1e-4)));
  vec2 st = vec2(dot(s, e1), dot(s, e2));
  float salt = floor(cell.y * 97.0);
  col *= mix(0.84, 1.16, hashCell(vec3(floor(st * 75.0), salt))) * mix(0.78, 1.22, hashCell(vec3(floor(st * 300.0), salt + 7.0)));
  vec2 g = abs(fract(st * 300.0) - 0.5) / 300.0;
  vec2 gs = abs(fract(st * 75.0) - 0.5) / 75.0;
  float streets = max(max(cityLine(g.x, 0.0003, 2.0 / uSize), cityLine(g.y, 0.0003, 2.0 / uSize)) * 0.22,
    max(cityLine(gs.x, 0.0005, 2.0 / uSize), cityLine(gs.y, 0.0005, 2.0 / uSize)) * 0.3);
  col *= 1.0 - streets;
  col = mix(col, vec3(0.3, 0.21, 0.14), cardMarks(s) * 0.55);
  vec2 net = cardNetwork(s);
  // Embers: a dull red bleed under the busiest crowds.
  float ember = net.y * smoothstep(0.45, 0.75, fbm(p * 9.0 + 70.0, 5) + 0.5);
  col += vec3(0.1, 0.018, 0.006) * ember;
  col = mix(col, vec3(0.85, 0.38, 0.08), max(net.x, cardLanes(s) * 0.6) * 0.7);
  col = mix(col, vec3(0.9, 0.22, 0.08), cardSpecks(s, net.y));
  return mix(col, vec3(0.42, 0.42, 0.45), smoothstep(0.93, 0.99, abs(s.y) + fbm(p * 5.0, 3) * 0.04) * 0.6);
}

// Card art emission: the line network, skylanes, ring marks and speck crowds.
float cityCardLights(vec3 s) {
  vec2 net = cardNetwork(s);
  return clamp(max(net.x, cardLanes(s) * 0.5) * 0.8 + cardMarks(s) * 0.07 + cardSpecks(s, net.y) * 0.22 + 0.01, 0.0, 1.0);
}

// Nearly flat crust with block-scale grain.
float planetHeight(vec3 s) {
  vec3 p = s * 1.1 + uSeedOff;
  float h = 0.02 + fbm(p * 40.0, 4) * 0.012 + fbm(p * 6.0, 3) * 0.01;
  if (uOctaveBoost > 0) {
    // Offline renders only (card art): block plates stand at their own heights, canyon seams cut between them.
    vec2 blocks = cardBlocks(p);
    h += (blocks.x - 1.0) * 0.004 - blocks.y * 0.002;
  }
  return h;
}

// Terrain without run-off erosion: height only.
Terrain planetTerrain(vec3 s) {
  return Terrain(planetHeight(s), 0.0, 0.0);
}

// Dense sprawl albedo (linear): dark umber districts with soft block grain, bold gold ring networks that read from far away.
vec4 planetSurface(vec3 s, Terrain terrain) {
  float h = terrain.h;
  if (uOctaveBoost > 0) return vec4(cityCardSurface(s), 0.0);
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
  if (uOctaveBoost > 0) return cityCardLights(s);
  vec3 p = s * 1.1 + uSeedOff;
  float density = smoothstep(0.35, 0.75, fbm(p * 3.0 + 40.0, 4) + 0.5);
  vec2 c = worley(p * 90.0);
  float speck = smoothstep(0.25, 0.0, c.x) * step(0.45, c.y);
  float haze = 0.04 + 0.08 * smoothstep(0.45, 0.85, fbm(p * 60.0, 3) + 0.5);
  return clamp((haze + speck * 0.6) * (0.25 + 0.75 * density) + cityPattern(s) * 0.5, 0.0, 1.0);
}

// Thin lavender veils and feathered streamers, with wound spiral storms.
float planetClouds(vec3 s) {
  return wispClouds(s, -0.08, 8, 0.75, 0.35);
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
  // Soft, part see-through cloud that shades itself and the sprawl.
  clouds: { spin: 0, height: 0.012, shadow: 0.6, bump: 0.012, opacity: 0.8, selfShadow: 0.5 },
  ocean: { roughness: 0.5 },
  // Gold networks glow on the day side too, like Coruscant seen from orbit.
  lights: { hex: "#ff8f3a", power: 0.85, day: 0.2 },
  sunPower: 4,
  exposure: 1.4,
  axisTilt: 0.5,
};
