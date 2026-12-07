// Shared GLSL for the space backdrop: cheap 2D value noise, pixel-aware fbm, colored point stars.
export const SPACE_NOISE_GLSL = /* glsl */ `
// Cheap 2D -> 1D hash.
float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

// Smooth value noise in 0..1.
float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

// Fractal noise; octaves finer than a pixel fade to their mean so far zoom does not shimmer.
float fbm(vec2 p, float freq, float px) {
  float sum = 0.0;
  float amp = 0.5;
  mat2 rot = mat2(0.8, 0.6, -0.6, 0.8);
  for (int i = 0; i < 5; i++) {
    float vis = 1.0 - smoothstep(0.2, 0.5, freq * px);
    // Octaves only get finer, so once one is sub-pixel the rest are too: add their mean and stop sampling.
    if (vis <= 0.0) {
      sum += amp * 2.0 * (1.0 - pow(0.5, float(5 - i))) * 0.5;
      break;
    }
    sum += amp * mix(0.5, vnoise(p * freq), vis);
    p = rot * p + 3.1;
    freq *= 2.03;
    amp *= 0.5;
  }
  return sum;
}

// Three-octave fbm for broad color fields.
float fbm3(vec2 p, float freq) {
  float sum = 0.0;
  float amp = 0.55;
  for (int i = 0; i < 3; i++) {
    sum += amp * vnoise(p * freq);
    p = mat2(0.8, -0.6, 0.6, 0.8) * p + 7.3;
    freq *= 2.1;
    amp *= 0.45;
  }
  return sum;
}

// Ridged fractal noise for thin dust and gas filaments.
float ridged(vec2 p, float freq, float px) {
  float sum = 0.0;
  float amp = 0.55;
  mat2 rot = mat2(0.8, -0.6, 0.6, 0.8);
  for (int i = 0; i < 4; i++) {
    float vis = 1.0 - smoothstep(0.2, 0.5, freq * px);
    // Sub-pixel from here on: add the remaining octaves' mean without sampling.
    if (vis <= 0.0) {
      sum += amp * 2.0 * (1.0 - pow(0.5, float(4 - i))) * 0.45;
      break;
    }
    float n = 1.0 - abs(vnoise(p * freq) * 2.0 - 1.0);
    sum += amp * mix(0.45, n * n, vis);
    p = rot * p + 5.7;
    freq *= 2.1;
    amp *= 0.5;
  }
  return sum;
}

// Stellar tint from a 0..1 hash: mostly white, some blue giants, warm dwarfs, rare red.
vec3 starTint(float h) {
  if (h < 0.18) return vec3(0.66, 0.78, 1.0);
  if (h < 0.62) return vec3(1.0, 0.98, 0.95);
  if (h < 0.88) return vec3(1.0, 0.86, 0.66);
  return vec3(1.0, 0.62, 0.45);
}

// One layer of point stars, one candidate per world cell; fades once cells shrink to a few pixels.
vec3 starLayer(vec2 p, float cell, float density, float px) {
  // Cells under a few pixels contribute nothing (vis is 0), so skip the hashing.
  if (cell < px * 4.0) return vec3(0.0);
  vec2 g = p / cell;
  vec2 id = floor(g);
  vec2 pos = vec2(hash21(id + 7.1), hash21(id + 13.7)) * 0.7 + 0.15;
  float d = length(fract(g) - pos) * cell;
  float b = hash21(id + 3.3);
  // Pixel-sized at every zoom: stars are points, so zooming in never swells them into fuzzy discs.
  float r = px * mix(0.7, 1.25, b * b);
  float vis = smoothstep(4.0, 14.0, cell / px) * step(hash21(id), density);
  float core = exp(-d * d / (r * r));
  // Rare bright stars get a small soft skirt so bloom catches them.
  float skirt = exp(-d / (r * 2.2)) * step(0.93, b) * 0.25;
  return starTint(hash21(id + 9.4)) * (core + skirt) * vis * mix(0.2, 1.0, b * b);
}

// Per-knot look: x is its size (0.8-1, as a share of the full blob), y its opacity (0.6-1). Spread evenly, so every
// knot stays but the field reads somewhat sparser.
vec2 knotVariety(vec2 id) {
  float bright = hash21(id + 19.3);
  float size = mix(0.8, 1.0, mix(bright, hash21(id + 23.1), 0.4));
  return vec2(size, mix(0.6, 1.0, bright));
}

// Soft blob per cell, kept only where density allows; each blob has its own size and opacity.
float knots(vec2 p, float cell, float density) {
  vec2 g = p / cell;
  vec2 id = floor(g);
  vec2 pos = vec2(hash21(id + 2.7), hash21(id + 5.9)) * 0.6 + 0.2;
  float d = length(fract(g) - pos);
  vec2 look = knotVariety(id);
  return exp(-d * d * 40.0 / (look.x * look.x)) * look.y * step(hash21(id + 11.0), density);
}
`;
