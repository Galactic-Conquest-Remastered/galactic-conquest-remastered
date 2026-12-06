// Earth-like weather cover for bake GLSL: cyclones, curl swirl, circulation bands, cumulus breakup, frontal streaks.
export const EARTH_CLOUDS_GLSL = /* glsl */ `
// Cloud cover 0..1; coverBias raises overall cover, cyclones and swirl set the storm count and twist.
float earthClouds(vec3 s, float coverBias, int cyclones, float swirl) {
  vec3 p = s;
  float cyc = 0.0;
  float eye = 1.0;
  for (int i = 0; i < cyclones + uLoopZero; i++) {
    vec3 hc = hashGrad(vec3(float(i), 3.0, 0.0) + floor(uSeedOff * 7.0));
    float hem = hc.y < 0.0 ? -1.0 : 1.0;
    float latc = hem * mix(0.3, 0.7, abs(hc.y));
    float lon = hc.x * PI;
    float rc = sqrt(1.0 - latc * latc);
    vec3 c = vec3(cos(lon) * rc, latc, sin(lon) * rc);
    float r = mix(0.14, 0.26, hc.z * 0.5 + 0.5);
    float d = acos(clamp(dot(s, c), -1.0, 1.0));
    float t = clamp(1.0 - d / r, 0.0, 1.0);
    p = rotateAxis(p, c, hem * swirl * t * t);
    cyc = max(cyc, t);
    eye = min(eye, smoothstep(0.008, 0.025, d));
  }
  for (int k = 0; k < 5 + uLoopZero; k++) {
    vec4 n = noised(p * 2.4 + uSeedOff * 0.5);
    vec3 g = n.yzw - p * dot(n.yzw, p);
    float band = sin(asin(clamp(p.y, -1.0, 1.0)) * 3.0);
    p = normalize(p + cross(p, g) * 0.012 * band);
  }
  vec3 w = p * 3.2 + uSeedOff;
  vec3 q = vec3(fbm(w, 4), fbm(w + vec3(5.2, 1.3, 2.8), 4), fbm(w + vec3(1.7, 9.2, 4.1), 4));
  float base = fbm(w * 1.4 + q * 1.2, 8);
  float weather = fbm(p * 1.1 + uSeedOff + 30.0, 3);
  float lat = asin(clamp(s.y, -1.0, 1.0));
  float alat = abs(lat);
  float zone = 0.18 * exp(-pow(lat / 0.14, 2.0))
    - 0.2 * exp(-pow((alat - 0.42) / 0.16, 2.0))
    + 0.14 * exp(-pow((alat - 0.95) / 0.22, 2.0));
  float puff = fbm(w * 9.0 + q * 2.0, 6);
  // Fine detail stretched along the winds frays the deck edges into wisps instead of round puffs.
  float fray = fbm(vec3(w.x * 14.0, w.y * 34.0, w.z * 14.0) + q * 4.0, 5);
  float d = base + weather * 0.55 + zone + cyc * 0.25 + coverBias + puff * 0.12 + fray * 0.12;
  float dens = smoothstep(0.02, 0.22, d) * (0.82 + 0.18 * smoothstep(0.1, 0.4, d));
  dens *= 0.74 + 0.52 * clamp(fbm(w * 22.0 + q * 3.0, 4) + 0.5, 0.0, 1.0) * 0.5;
  vec2 cell = worley(w * 48.0 + q * 4.0);
  float field = smoothstep(0.0, 0.25, fbm(w * 4.0 + 50.0, 4)) * smoothstep(-0.14, 0.02, d) * smoothstep(0.16, 0.05, d);
  float popcorn = smoothstep(0.55, 0.0, cell.x) * cell.y * field;
  dens = max(dens, popcorn * 0.28);
  float streak = fbm(vec3(p.x * 5.0, p.y * 18.0, p.z * 5.0) + q * 1.5, 6);
  dens = max(dens, smoothstep(0.1, 0.4, streak) * 0.35 * smoothstep(0.1, 0.4, alat + weather));
  return clamp(dens * eye, 0.0, 1.0);
}
`;
