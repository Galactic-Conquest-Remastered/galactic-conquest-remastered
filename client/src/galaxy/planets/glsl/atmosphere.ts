// Runtime GLSL for baked planets: Rayleigh/Mie single plus tabled multiple scattering in planet units, filmic tonemap, dither.
// Multiple scattering is drawn only when MULTI_SCATTER is defined (High fidelity planets): it is the one per-frame cost.
export const ATMOSPHERE_GLSL = /* glsl */ `
uniform float uAtmoTop;
uniform float uHr;
uniform float uHm;
uniform vec3 uBetaR;
uniform float uBetaM;
uniform float uMieG;
uniform float uSunPower;
uniform float uExposure;
uniform vec3 uWhiteBalance;
#ifdef MULTI_SCATTER
// Multiple-scattering table (MultiScatterTable.ts): light per unit scattering, by sun angle (x) and height (y).
uniform sampler2D uMultiScatter;
#endif

const float PI = 3.14159265359;
// Must match MULTI_SCATTER_SIZE in MultiScatterTable.ts.
const float MS_TABLE_SIZE = 32.0;
// Share of the tabled multiple scattering drawn at the limb. Map atmospheres are far thicker than Earth's for
// their look, so the full physical amount would wash the disk out; callers fade it toward the disk center.
const float MS_STRENGTH = 0.25;

// Near and far hits of a ray with a sphere at the origin; misses return (1e9, -1e9).
vec2 raySphere(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float h = b * b - c;
  if (h < 0.0) return vec2(1e9, -1e9);
  h = sqrt(h);
  return vec2(-b - h, -b + h);
}

// Rayleigh and Mie densities at a point (planet radius 1).
vec2 atmoDensity(vec3 p) {
  float h = max(length(p) - 1.0, 0.0);
  return exp(-h / vec2(uHr, uHm));
}

// Light left after passing through the given optical depths.
vec3 extinction(vec2 od) {
  return exp(-(uBetaR * od.x + uBetaM * 1.11 * od.y));
}

// Optical depth from p to the top of the atmosphere along l.
vec2 sunDepth(vec3 p, vec3 l) {
  float t = raySphere(p, l, uAtmoTop).y;
  float ds = max(t, 0.0) / 6.0;
  vec2 od = vec2(0.0);
  for (int i = 0; i < 6; i++) od += atmoDensity(p + l * (ds * (float(i) + 0.5)));
  return od * ds;
}

// Soft planet shadow: 0 where the sun ray from p is blocked by the planet.
float planetShadow(vec3 p, vec3 l) {
  float tc = dot(p, l);
  if (tc > 0.0) return 1.0;
  return smoothstep(0.985, 1.012, length(p - l * tc));
}

// Sunlight reaching p after the atmosphere and the planet shadow.
vec3 sunAt(vec3 p, vec3 l) {
  return uSunPower * extinction(sunDepth(p, l)) * planetShadow(p, l);
}

#ifdef MULTI_SCATTER
// Light scattered more than once at p, per unit scattering and unit sun; reaches past the terminator.
vec3 multiScatter(vec3 p, vec3 l) {
  float r = length(p);
  vec2 uv = vec2(dot(p / r, l) * 0.5 + 0.5, clamp((r - 1.0) / (uAtmoTop - 1.0), 0.0, 1.0));
  return texture(uMultiScatter, (uv * (MS_TABLE_SIZE - 1.0) + 0.5) / MS_TABLE_SIZE).rgb;
}
#endif

// Single plus multiple scattering along ro + rd * [t0, t1], the multiple part scaled by ms; writes the view transmittance.
vec3 inscatter(vec3 ro, vec3 rd, float t0, float t1, vec3 l, float jitter, float ms, out vec3 trans) {
  const int N = 14;
  float ds = max(t1 - t0, 0.0) / float(N);
  vec2 odView = vec2(0.0);
  vec3 sumR = vec3(0.0);
  vec3 sumM = vec3(0.0);
  vec3 sumMs = vec3(0.0);
  for (int i = 0; i < N; i++) {
    vec3 p = ro + rd * (t0 + ds * (float(i) + jitter));
    vec2 d = atmoDensity(p) * ds;
    odView += d;
#ifdef MULTI_SCATTER
    sumMs += extinction(odView) * (uBetaR * d.x + vec3(uBetaM * d.y)) * multiScatter(p, l);
#endif
    float sh = planetShadow(p, l);
    if (sh > 0.0) {
      vec3 t = extinction(odView + sunDepth(p, l)) * sh;
      sumR += t * d.x;
      sumM += t * d.y;
    }
  }
  trans = extinction(odView);
  float mu = dot(rd, l);
  float pr = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
  float g = uMieG;
  float g2 = g * g;
  float pm = 3.0 / (8.0 * PI) * ((1.0 - g2) * (1.0 + mu * mu)) / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * g * mu, 1.5));
  return uSunPower * (sumR * uBetaR * pr + sumM * uBetaM * pm + sumMs * ms);
}

// Interleaved gradient noise in 0..1 for per-pixel jitter and dither.
float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}

// ACES filmic fit (Stephen Hill), same matrices as three.js.
vec3 acesFilmic(vec3 c) {
  const mat3 inM = mat3(
    vec3(0.59719, 0.07600, 0.02840),
    vec3(0.35458, 0.90834, 0.13383),
    vec3(0.04823, 0.01566, 0.83777));
  const mat3 outM = mat3(
    vec3(1.60475, -0.10208, -0.00327),
    vec3(-0.53108, 1.10813, -0.07276),
    vec3(-0.07367, -0.00605, 1.07602));
  c = inM * c;
  vec3 a = c * (c + 0.0245786) - 0.000090537;
  vec3 b = c * (0.983729 * c + 0.4329510) + 0.238081;
  return clamp(outM * (a / b), 0.0, 1.0);
}

// Linear to sRGB transfer.
vec3 linearToSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}

// HDR radiance to the display value the canvas expects (scene renders flat).
vec3 present(vec3 c) {
  vec3 o = linearToSrgb(acesFilmic(c * uWhiteBalance * uExposure));
  return max(o + (ign(gl_FragCoord.xy) - 0.5) / 255.0, 0.0);
}
`;
