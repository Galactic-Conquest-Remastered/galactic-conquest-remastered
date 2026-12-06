// Bake-time GLSL erosion filter: run-off gullies and ridges on a sphere, after the stripe erosion filters of
// Clay John, Fewes and Rune Skovbo Johansen (own implementation). Needs the bake noise library (hashCell, uLoopZero).
export const EROSION_GLSL = /* glsl */ `
const float STRIPE_TAU = 6.28318530718;

// Run-off stripes at one scale: each lattice corner holds a random stripe phase, corners blend with quintic
// weights. x runs -1 in a gully to 1 on a ridge; yzw is its gradient in p (blend-weight terms dropped).
vec4 gullyStripes(vec3 p, vec3 across) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float v = 0.0;
  float d = 0.0;
  float w2 = 0.0;
  for (int c = 0; c < 8 + uLoopZero; c++) {
    vec3 o = vec3(float(c & 1), float((c >> 1) & 1), float((c >> 2) & 1));
    vec3 w3 = mix(1.0 - u, u, o);
    float w = w3.x * w3.y * w3.z;
    float ph = STRIPE_TAU * (dot(f - o, across) + hashCell(i + o));
    v += w * cos(ph);
    d -= w * sin(ph);
    w2 += w * w;
  }
  // Blending random phases cancels toward cell centers; rescale so stripes keep their depth there.
  float k = inversesqrt(max(w2, 1e-4)) * 0.8;
  return vec4(clamp(v * k, -1.0, 1.0), across * (STRIPE_TAU * d * k));
}

/** Eroded detail: height offset, gully depth 0..1 and ridge height 0..1 (amplitude-weighted over octaves). */
struct Erosion {
  float h;
  float gully;
  float ridge;
};

// Gullies and ridges cut into terrain at unit direction s whose height gradient per radian is slope.
// freq: stripes per radian of the coarsest octave; amp: its height; maxFreq: finest stripes worth drawing.
// Each finer octave halves in height and runs down the slope the coarser stripes left, so small gullies
// branch into larger ones; branch sets how strongly (0 keeps every octave on the base slope).
// Flat ground (slope near 0) gets no erosion: run-off needs a fall line.
Erosion erosionFilter(vec3 s, vec3 slope, float freq, float amp, float maxFreq, float branch) {
  Erosion e = Erosion(0.0, 0.0, 0.0);
  vec3 g = slope - s * dot(slope, s);
  float fall = smoothstep(0.01, 0.25, length(g));
  float a = amp;
  float f = freq;
  float wsum = 0.0;
  vec3 seed = uSeedOff * 1.7 + 11.0;
  for (int i = 0; i < 8 + uLoopZero; i++) {
    if (f > maxFreq) break;
    vec3 gt = g - s * dot(g, s);
    float steep = length(gt);
    vec3 down = steep > 1e-5 ? gt / steep : normalize(cross(s, vec3(0.31, 0.83, 0.47)));
    vec3 across = cross(s, down);
    vec4 st = gullyStripes(s * f + seed + float(i) * vec3(5.3, 1.1, 7.7), across);
    // Gullies cut deeper than ridges rise: sharpen the low side of the stripe.
    float shaped = st.x > 0.0 ? st.x * 0.6 : -pow(-st.x, 0.7);
    e.h += shaped * a;
    g += st.yzw * (a * f * branch);
    e.gully += max(-st.x, 0.0) * a;
    e.ridge += max(st.x, 0.0) * a;
    wsum += a;
    a *= 0.5;
    f *= 2.0;
  }
  float inv = fall / max(wsum, 1e-6);
  e.h *= fall;
  e.gully *= inv;
  e.ridge *= inv;
  return e;
}
`;
