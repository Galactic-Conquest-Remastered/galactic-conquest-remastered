// Bake-time GLSL noise: PCG-hashed gradient noise with derivatives, fbm (also with gradient, or fitted to the bake's
// texel size), eroded fbm, worley, axis rotation. Needs `uniform float uTerrainTexels` declared before it.
// Loop bounds read uLoopZero (always 0) so ANGLE's D3D compiler keeps real loops; unrolled call sites took ~1 min per recipe to compile.
export const BAKE_NOISE_GLSL = /* glsl */ `
uniform int uLoopZero;
// Extra fbm octaves for offline renders (card art); 0 on the live map.
uniform int uOctaveBoost;
#define LOOP_ONE (1 + uLoopZero)

// PCG 3D integer hash (Jarzynski & Olano 2020).
uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}

// Lattice gradient in -1..1 for an integer cell.
vec3 hashGrad(vec3 i) {
  return vec3(pcg3d(uvec3(ivec3(i) + 1048576))) * (2.0 / 4294967295.0) - 1.0;
}

// Lattice scalar in 0..1 for an integer cell.
float hashCell(vec3 i) {
  return float(pcg3d(uvec3(ivec3(i) + 2097152)).x) / 4294967295.0;
}

// Gradient noise value plus analytic gradient, after Inigo Quilez, https://www.shadertoy.com/view/4dffRH.
// Copyright (c) 2017 Inigo Quilez. MIT License; full text in THIRD-PARTY-NOTICES.md.
vec4 noised(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  vec3 du = 30.0 * f * f * (f * (f - 2.0) + 1.0);
  vec3 ga = hashGrad(i + vec3(0.0, 0.0, 0.0));
  vec3 gb = hashGrad(i + vec3(1.0, 0.0, 0.0));
  vec3 gc = hashGrad(i + vec3(0.0, 1.0, 0.0));
  vec3 gd = hashGrad(i + vec3(1.0, 1.0, 0.0));
  vec3 ge = hashGrad(i + vec3(0.0, 0.0, 1.0));
  vec3 gf = hashGrad(i + vec3(1.0, 0.0, 1.0));
  vec3 gg = hashGrad(i + vec3(0.0, 1.0, 1.0));
  vec3 gh = hashGrad(i + vec3(1.0, 1.0, 1.0));
  float va = dot(ga, f - vec3(0.0, 0.0, 0.0));
  float vb = dot(gb, f - vec3(1.0, 0.0, 0.0));
  float vc = dot(gc, f - vec3(0.0, 1.0, 0.0));
  float vd = dot(gd, f - vec3(1.0, 1.0, 0.0));
  float ve = dot(ge, f - vec3(0.0, 0.0, 1.0));
  float vf = dot(gf, f - vec3(1.0, 0.0, 1.0));
  float vg = dot(gg, f - vec3(0.0, 1.0, 1.0));
  float vh = dot(gh, f - vec3(1.0, 1.0, 1.0));
  float k7 = -va + vb + vc - vd + ve - vf - vg + vh;
  float v = va + u.x * (vb - va) + u.y * (vc - va) + u.z * (ve - va)
    + u.x * u.y * (va - vb - vc + vd) + u.y * u.z * (va - vc - ve + vg)
    + u.z * u.x * (va - vb - ve + vf) + k7 * u.x * u.y * u.z;
  vec3 d = ga + u.x * (gb - ga) + u.y * (gc - ga) + u.z * (ge - ga)
    + u.x * u.y * (ga - gb - gc + gd) + u.y * u.z * (ga - gc - ge + gg)
    + u.z * u.x * (ga - gb - ge + gf) + (-ga + gb + gc - gd + ge - gf - gg + gh) * u.x * u.y * u.z
    + du * (vec3(vb, vc, ve) - va
      + u.yzx * vec3(va - vb - vc + vd, va - vc - ve + vg, va - vb - ve + vf)
      + u.zxy * vec3(va - vb - ve + vf, va - vb - vc + vd, va - vc - ve + vg)
      + u.yzx * u.zxy * k7);
  return vec4(v, d);
}

// Gradient noise value only.
float gnoise(vec3 x) {
  return noised(x).x;
}

// Fractal sum of gradient noise, roughly -0.5..0.5.
float fbm(vec3 p, int octaves) {
  float s = 0.0;
  float a = 0.5;
  for (int i = 0; i < octaves + uLoopZero + uOctaveBoost; i++) {
    s += a * gnoise(p);
    p = p * 2.03 + vec3(1.7, 9.2, 3.1);
    a *= 0.5;
  }
  return s;
}

// Share (0..1) of a pattern with freq cells per radian that this bake's texels can hold: all of it from 2.5 texels
// per cell up, none under 1.25. A finer pattern would alias into grain, so recipes fade it to its mean with this.
float detailFade(float freq) {
  return smoothstep(0.8, 0.4, freq / (uTerrainTexels * 0.6366));
}

// fbm whose first octave has baseFreq cells per radian; octaves too fine for this bake's texels are left out.
float fbmFit(vec3 p, int octaves, float baseFreq) {
  float s = 0.0;
  float a = 0.5;
  float f = baseFreq;
  for (int i = 0; i < octaves + uLoopZero + uOctaveBoost; i++) {
    float keep = detailFade(f);
    if (keep <= 0.0) break;
    s += a * keep * gnoise(p);
    p = p * 2.03 + vec3(1.7, 9.2, 3.1);
    a *= 0.5;
    f *= 2.03;
  }
  return s;
}

// fbm with its gradient in p (yzw); same octaves as fbm, so fbmd(p, n).x == fbm(p, n).
vec4 fbmd(vec3 p, int octaves) {
  vec4 s = vec4(0.0);
  float a = 0.5;
  float f = 1.0;
  for (int i = 0; i < octaves + uLoopZero + uOctaveBoost; i++) {
    vec4 n = noised(p);
    s += a * vec4(n.x, n.yzw * f);
    p = p * 2.03 + vec3(1.7, 9.2, 3.1);
    f *= 2.03;
    a *= 0.5;
  }
  return s;
}

// Fbm that damps detail on steep ground so hills read as eroded valleys and ridges.
float erodedFbm(vec3 p, vec3 s, int octaves) {
  float a = 0.0;
  float b = 0.5;
  float f = 1.0;
  vec3 d = vec3(0.0);
  for (int i = 0; i < octaves + uLoopZero + uOctaveBoost; i++) {
    vec4 n = noised(p * f + float(i) * vec3(1.7, 9.2, 3.1));
    vec3 g = n.yzw - s * dot(n.yzw, s);
    d += g;
    a += b * n.x / (1.0 + dot(d, d));
    b *= 0.5;
    f *= 2.0;
  }
  return a;
}

// Worley F1 distance and the nearest cell's id.
vec2 worley(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  float best = 8.0;
  float id = 0.0;
  for (int z = -1; z <= LOOP_ONE; z++) {
    for (int y = -1; y <= LOOP_ONE; y++) {
      for (int x = -1; x <= LOOP_ONE; x++) {
        vec3 g = vec3(float(x), float(y), float(z));
        vec3 r = g + hashGrad(i + g) * 0.5 + 0.5 - f;
        float d = dot(r, r);
        if (d < best) {
          best = d;
          id = hashCell(i + g);
        }
      }
    }
  }
  return vec2(sqrt(best), id);
}

// Worley F2 - F1 (0 on cell borders, rising toward cell centers) and the nearest cell's id.
vec2 worleyEdge(vec3 p) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  float best = 8.0;
  float second = 8.0;
  float id = 0.0;
  for (int z = -1; z <= LOOP_ONE; z++) {
    for (int y = -1; y <= LOOP_ONE; y++) {
      for (int x = -1; x <= LOOP_ONE; x++) {
        vec3 g = vec3(float(x), float(y), float(z));
        vec3 r = g + hashGrad(i + g) * 0.5 + 0.5 - f;
        float d = dot(r, r);
        if (d < best) {
          second = best;
          best = d;
          id = hashCell(i + g);
        } else if (d < second) {
          second = d;
        }
      }
    }
  }
  return vec2(sqrt(second) - sqrt(best), id);
}

// Antialiased line 0..1 where e is under half-width w; a line thinner than a texel fades instead of breaking up.
float bakeLine(float e, float w) {
  float aa = max(fwidth(e), 1e-5);
  return (1.0 - smoothstep(w - aa, w + aa, e)) * min(w / aa, 1.0);
}

// Rotates v around unit axis k by angle a (Rodrigues).
vec3 rotateAxis(vec3 v, vec3 k, float a) {
  float c = cos(a);
  float s = sin(a);
  return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c);
}
`;
