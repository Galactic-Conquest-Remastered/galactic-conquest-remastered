// Impact craters for bake GLSL (needs the bake noise library and tangentFrame): crater height fields, and young
// craters with bright ejecta rays.
export const CRATERS_GLSL = /* glsl */ `
// Nearest crater at one scale: x = distance from its centre in crater radii, y = its id. Only a share of cells
// hold a crater, and the search skips the empty ones, so no rim is cut off at a cell border.
vec2 craterSite(vec3 p, float freq, float share) {
  vec3 x = p * freq;
  vec3 i = floor(x);
  vec3 f = fract(x);
  float best = 64.0;
  float id = 0.0;
  for (int z = -1; z <= LOOP_ONE; z++) {
    for (int y = -1; y <= LOOP_ONE; y++) {
      for (int xx = -1; xx <= LOOP_ONE; xx++) {
        vec3 g = vec3(float(xx), float(y), float(z));
        float cid = hashCell(i + g);
        if (fract(cid * 7.31) < 1.0 - share) continue;
        vec3 r = g + hashGrad(i + g) * 0.5 + 0.5 - f;
        float d = length(r) / mix(0.16, 0.4, fract(cid * 13.7));
        if (d < best) {
          best = d;
          id = cid;
        }
      }
    }
  }
  return vec2(best, id);
}

// Height of a crater at d radii from its centre: bowl, raised rim. A large one (complex 1) has a flat floor and
// a central peak instead of a round bowl.
float craterShape(float d, float depth, float complex) {
  float bowl = -depth * (1.0 - smoothstep(0.4 * complex, 1.0, d));
  float rim = depth * 0.4 * exp(-pow((d - 1.05) / 0.2, 2.0));
  float peak = depth * 0.45 * complex * exp(-pow(d / 0.14, 2.0));
  return bowl + rim + peak;
}

// Impact craters at one scale: bowl, raised rim, only a share of cells hold one (rims can clip at cell borders).
float craterField(vec3 p, float freq, float share, float depth) {
  vec2 w = worley(p * freq);
  float on = step(1.0 - share, fract(w.y * 7.31));
  float radius = mix(0.16, 0.4, fract(w.y * 13.7));
  float d = w.x / radius;
  float bowl = -depth * (1.0 - smoothstep(0.0, 1.0, d));
  float rim = depth * 0.4 * exp(-pow((d - 1.05) / 0.2, 2.0));
  return on * (bowl + rim);
}

// Impact craters at one scale with whole rims; depth over about 0.03 makes large craters with floors and peaks.
float craterBowls(vec3 p, float freq, float share, float depth) {
  vec2 c = craterSite(p, freq, share);
  if (c.x > 1.7) return 0.0;
  return craterShape(c.x, depth, smoothstep(0.02, 0.04, depth));
}

// Nearest young ray crater to unit direction s, on a grid of freq cells per radian with no offset, so a site's
// grid position is also its direction from the planet's centre: x = distance in crater radii, y = angle round the
// centre 0..1, z = its id (0 when none is in reach), w = its radius in radians. salt reseeds the sites.
vec4 rayCrater(vec3 s, float freq, float share, vec3 salt) {
  vec3 x = s * freq;
  vec3 i = floor(x);
  float best = 64.0;
  float id = 0.0;
  float radius = 0.0;
  vec3 centre = s;
  for (int z = -1; z <= LOOP_ONE; z++) {
    for (int y = -1; y <= LOOP_ONE; y++) {
      for (int xx = -1; xx <= LOOP_ONE; xx++) {
        vec3 g = vec3(float(xx), float(y), float(z));
        float cid = hashCell(i + g + salt);
        if (fract(cid * 7.31) > share) continue;
        vec3 site = i + g + hashGrad(i + g + salt) * 0.35 + 0.5;
        float up = length(site);
        // Sites well above or below the surface belong to no place on it.
        if (abs(up - freq) > 0.5) continue;
        vec3 c = site / up;
        float r = mix(0.012, 0.028, fract(cid * 13.7));
        float d = acos(clamp(dot(s, c), -1.0, 1.0)) / r;
        if (d < best) {
          best = d;
          id = cid;
          radius = r;
          centre = c;
        }
      }
    }
  }
  if (id == 0.0) return vec4(64.0, 0.0, 0.0, 0.0);
  vec3 u1;
  vec3 u2;
  tangentFrame(centre, u1, u2);
  return vec4(best, atan(dot(s, u2), dot(s, u1)) / 6.2831853 + 0.5, id, radius);
}

// Bright ejecta of a ray crater 0..1: a blanket round the rim, and thin rays of uneven length and strength.
float craterRays(vec4 rc) {
  if (rc.z == 0.0 || rc.x > 16.0) return 0.0;
  float d = rc.x;
  float blanket = smoothstep(0.85, 1.05, d) * exp(-max(d - 1.0, 0.0) / 1.1) * 0.8;
  float best = 0.0;
  // Two sets of rays at different counts, so they do not fall on an even fan.
  for (int k = 0; k < 2 + uLoopZero; k++) {
    float count = k == 0 ? 13.0 : 29.0;
    float at = rc.y * count + rc.z * 31.0;
    float h = hashCell(vec3(mod(floor(at), count), floor(rc.z * 9973.0), float(k)));
    float reach = mix(3.0, 15.0, fract(h * 7.1)) * (k == 0 ? 1.0 : 0.6);
    float spike = pow(1.0 - abs(fract(at) - 0.5) * 2.0, k == 0 ? 3.0 : 2.0);
    best = max(best, spike * step(0.4, h) * h * smoothstep(reach, reach * 0.3, d) * smoothstep(0.9, 1.3, d));
  }
  return clamp(max(blanket, best * (0.6 + 0.6 * exp(-d / 5.0))), 0.0, 1.0);
}
`;
