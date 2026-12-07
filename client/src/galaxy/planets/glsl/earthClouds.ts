// Earth-like weather cover for bake GLSL: cyclones, curl swirl, circulation bands, cumulus breakup, frontal streaks;
// plus the card art's cloud models: soft wisps, and weather built per cloud type.
export const EARTH_CLOUDS_GLSL = /* glsl */ `
// Seeded cyclone i: xyz = unit centre (mid-latitudes of either hemisphere), w = radius in radians.
vec4 cycloneAt(int i) {
  vec3 hc = hashGrad(vec3(float(i), 3.0, 0.0) + floor(uSeedOff * 7.0));
  float hem = hc.y < 0.0 ? -1.0 : 1.0;
  float latc = hem * mix(0.3, 0.7, abs(hc.y));
  float lon = hc.x * PI;
  float rc = sqrt(1.0 - latc * latc);
  return vec4(cos(lon) * rc, latc, sin(lon) * rc, mix(0.14, 0.26, hc.z * 0.5 + 0.5));
}

// Winds s around the cyclone centres; cyc is the nearest storm's strength 0..1, eye is 0 inside a storm's eye.
vec3 cycloneWarp(vec3 s, int cyclones, float swirl, out float cyc, out float eye) {
  vec3 p = s;
  cyc = 0.0;
  eye = 1.0;
  for (int i = 0; i < cyclones + uLoopZero; i++) {
    vec4 cy = cycloneAt(i);
    float d = acos(clamp(dot(s, cy.xyz), -1.0, 1.0));
    float t = clamp(1.0 - d / cy.w, 0.0, 1.0);
    p = rotateAxis(p, cy.xyz, (cy.y < 0.0 ? -1.0 : 1.0) * swirl * t * t);
    cyc = max(cyc, t);
    eye = min(eye, smoothstep(0.008, 0.025, d));
  }
  return p;
}

// Cloud cover 0..1; coverBias raises overall cover, cyclones and swirl set the storm count and twist.
float earthClouds(vec3 s, float coverBias, int cyclones, float swirl) {
  float cyc;
  float eye;
  vec3 p = cycloneWarp(s, cyclones, swirl, cyc, eye);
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

// Offline card renders only: soft layered weather. Curl flow winds the cover into streamers; thin veils and
// feathered strands carry most of it, and dense lumpy cores (scaled by body) sit only at the heart of each system.
// cumulus 0 gives smooth wind-drawn wisps; toward 1 the flow weakens, the veils break into clustered puffs, the
// cores turn lumpy, and small-cell fields fill the gaps.
float wispClouds(vec3 s, float coverBias, int cyclones, float body, float cumulus) {
  float cyc;
  float eye;
  vec3 p = cycloneWarp(s, cyclones, 7.0, cyc, eye);
  for (int i = 0; i < 28 + uLoopZero; i++) {
    vec3 gA = noised(p * 2.6 + uSeedOff + 40.0).yzw;
    vec3 gB = noised(p * 8.0 + uSeedOff + 43.0).yzw;
    vec3 gC = noised(p * 24.0 + uSeedOff + 47.0).yzw;
    p = normalize(p + (cross(p, gA) * 0.005 + cross(p, gB) * 0.0018 + cross(p, gC) * 0.0006) * (1.0 - 0.35 * cumulus));
  }
  vec3 w = p * 3.2 + uSeedOff;
  float lat = asin(clamp(p.y, -1.0, 1.0));
  float systems = fbm(w * 0.45 + 30.0, 4) * 1.6 + fbm(w * 1.3 + 12.0, 5) * 0.7 + cyc * 0.35 + coverBias;
  float mass = smoothstep(-0.1, 0.35, systems);
  // Noise stretched along the winds; the curl flow above draws it into long feathered strands.
  float strands = fbm(vec3(p.x * 4.0, lat * 11.0, p.z * 4.0) + uSeedOff + 3.0, 6) + 0.5;
  float fibers = fbm(vec3(p.x * 14.0, lat * 42.0, p.z * 14.0) + uSeedOff + 7.0, 5) + 0.5;
  float thread = pow(1.0 - min(abs(fbm(vec3(p.x * 6.0, lat * 18.0, p.z * 6.0) + uSeedOff + 17.0, 5)) * 7.0, 1.0), 2.0);
  float billow = fbm(w * 5.0 + 60.0, 6) + 0.5;
  // The veil is mostly soft blotches; strands and fibres only fray it.
  float veil = mass * (0.3 * mass + smoothstep(0.3, 0.8, billow * 0.55 + strands * 0.5)) * (0.6 + 0.4 * fibers);
  float feather = mass * thread * smoothstep(0.3, 0.6, billow) * 0.6;
  float lump = pow(clamp(1.0 - worley(w * 7.0).x, 0.0, 1.0), 2.0);
  float core = smoothstep(0.45, 0.9, systems + billow * 0.35 - 0.2) * (0.55 + 0.25 * lump + 0.2 * fibers);
  // Puffs sit on the unwound sphere so they stay round: cauliflower clusters down to single cells.
  vec3 u = s * 3.2 + uSeedOff;
  float puffA = 1.0 - worley(u * 13.0 + billow).x;
  float puffB = 1.0 - worley(u * 36.0 + billow * 1.5).x;
  float puffC = 1.0 - worley(u * 90.0 + billow * 2.0).x;
  float granular = smoothstep(0.45, 0.9, puffA * 0.35 + puffB * 0.35 + puffC * 0.2 + (fbm(u * 20.0 + 90.0, 6) + 0.5) * 0.4);
  float thin = (veil * 0.38 + feather * 0.3) * mix(1.0, 0.45 + 0.95 * granular, cumulus);
  float dens = thin + core * body * mix(1.0, 0.7 + 0.4 * granular, cumulus);
  vec2 cell = worley(u * 46.0 + billow * 2.0);
  float field = smoothstep(0.05, 0.3, fbm(w * 1.7 + 50.0, 4)) * (1.0 - smoothstep(0.3, 0.7, mass));
  float popcorn = smoothstep(0.5, 0.1, cell.x) * smoothstep(0.2, 0.7, cell.y) * field;
  dens = max(dens, popcorn * 0.5 * cumulus);
  return clamp(dens * eye, 0.0, 1.0);
}

// Offline card renders only. Spiral storms after Mundi's stormCover (MIT, Copyright (c) 2026 Bill Brown; full text
// in THIRD-PARTY-NOTICES.md): log-spiral rain bands round each cyclone, a dense core with a clear eye on tropical
// storms, a comma tail and solid middle on mid-latitude lows. Noise bends the arms so no two storms match.
float stormSpirals(vec3 s, int cyclones) {
  float best = 0.0;
  for (int i = 0; i < cyclones + uLoopZero; i++) {
    vec4 cy = cycloneAt(i);
    float R = cy.w * 1.2;
    float cd = dot(s, cy.xyz);
    if (cd < cos(R * 2.6)) continue;
    float spin = cy.y < 0.0 ? -1.0 : 1.0;
    bool tropical = abs(cy.y) < 0.5;
    vec3 e = normalize(cross(vec3(0.0, 1.0, 0.0), cy.xyz));
    vec3 n = cross(cy.xyz, e);
    float wobble = fbm(s * 9.0 + float(i) * 3.1 + uSeedOff, 4);
    float r = acos(clamp(cd, -1.0, 1.0)) / R * (1.0 + wobble * 0.6);
    float az = atan(dot(s, n), dot(s, e)) + wobble * 1.6;
    float arms = tropical ? 3.0 : 2.0;
    float tight = tropical ? 2.6 : 1.6;
    float band = 0.5 + 0.5 * sin(arms * az + spin * tight * log(max(r, 0.12)) * 3.0);
    float body = exp(-r * r * (tropical ? 1.6 : 1.1));
    float v = body * mix(0.2, 1.0, band * band);
    if (tropical) v = max(v, exp(-r * r * 9.0) * 1.1) * smoothstep(0.05, 0.13, r);
    else v = max(v * (0.75 + 0.35 * cos(az * spin - 1.2)), exp(-r * r * 5.0) * 0.85);
    best = max(best, v);
  }
  return clamp(best, 0.0, 1.0);
}

// Offline card renders only. Weather by cloud type, after Mundi's cloud painter (MIT, Copyright (c) 2026 Bill
// Brown): swirled mid-latitude fronts, spiral storms, equatorial thunderstorm clusters, cell decks over the
// subtropics, trade-wind cumulus, polar overcast and cirrus. Curl flow winds the fronts first. Worley-fbm then
// erodes the cover (the Perlin-Worley remap of Schneider's Nubis clouds): thin cloud breaks into separate puffs,
// cores stay solid with cauliflower tops. The result is cover and height in one: thicker cloud stands taller.
float weatherClouds(vec3 s, float coverBias, int cyclones) {
  float cyc;
  float eye;
  vec3 p = cycloneWarp(s, cyclones, 5.0, cyc, eye);
  for (int i = 0; i < 16 + uLoopZero; i++) {
    vec3 gA = noised(p * 2.6 + uSeedOff + 40.0).yzw;
    vec3 gB = noised(p * 8.0 + uSeedOff + 43.0).yzw;
    vec3 gC = noised(p * 24.0 + uSeedOff + 47.0).yzw;
    p = normalize(p + cross(p, gA) * 0.005 + cross(p, gB) * 0.0018 + cross(p, gC) * 0.0006);
  }
  vec3 o = uSeedOff;
  float towers = fbm(s * 16.0 + o + 9.0, 3) * 2.0;
  float latDeg = asin(clamp(s.y, -1.0, 1.0)) * 57.29578;
  float alat = abs(latDeg);
  float phi = atan(s.z, -s.x);
  float flowLat = asin(clamp(p.y, -1.0, 1.0));

  // Fronts: a warp stretched east-west makes long bands, not blobs; wind-drawn strands feather their flanks.
  float qx = fbm(vec3(p.x * 1.2, p.y * 2.4, p.z * 1.2) + o, 3) * 2.0;
  float qy = fbm(vec3(p.x, p.y * 2.0, p.z) + o + 4.7, 3) * 2.0;
  float front = fbm(vec3(p.x + qx * 0.8, p.y * 1.6 + qy * 0.8, p.z + qx * 0.4) * 2.2 + o, 7) * 2.0;
  float strands = fbm(vec3(p.x * 4.0, flowLat * 11.0, p.z * 4.0) + o + 3.0, 6);
  float midBand = smoothstep(25.0, 38.0, alat) * (1.0 - smoothstep(68.0, 80.0, alat));
  // A gentle ramp and convective texture keep the cover mid-range, so erosion works through the whole front.
  float fronts = smoothstep(-0.3, 0.8, front + coverBias + cyc * 0.2 + strands * 0.7) * (0.75 + 0.25 * midBand)
    * (0.6 + 0.4 * smoothstep(-0.15, 0.35, towers));
  fronts = max(fronts, stormSpirals(s, cyclones));

  // Equatorial thunderstorm clusters along a wandering band.
  float off = (latDeg - 4.0 * sin(phi * 2.0)) / 9.0;
  float clump = fbm(s * 3.0 + o + 20.0, 3) * 2.0;
  float storms = exp(-off * off) * smoothstep(0.0, 0.25, clump + 0.1) * smoothstep(-0.15, 0.35, towers);

  // Stratocumulus: sheets of small closed cells (bright centres, dark rims) over cool subtropical water.
  float zone = smoothstep(8.0, 16.0, alat) * (1.0 - smoothstep(32.0, 42.0, alat));
  float cool = smoothstep(-0.1, 0.3, fbm(s * 1.3 + o + 60.0, 3) * 2.0);
  float sheet = smoothstep(-0.2, 0.25, fbm(s * 2.5 + o + 3.0, 3) * 2.0 + 0.4 * cool - 0.05);
  vec3 cellAt = s + (fbm(s * 40.0 + o, 3) + 0.5) * 0.004;
  float cells = smoothstep(0.0, 0.45, worleyEdge(cellAt * 230.0 + o).x) * 0.65 + smoothstep(0.0, 0.4, worleyEdge(cellAt * 520.0 + o).x) * 0.35;
  float strato = zone * (0.25 + 0.75 * cool) * sheet * cells * 0.8;

  float polar = smoothstep(62.0, 80.0, alat) * smoothstep(-0.3, 0.2, fbm(s * 3.0 + o + 33.0, 4) * 2.0) * 0.8;
  float cover = 1.0 - (1.0 - fronts) * (1.0 - storms) * (1.0 - strato) * (1.0 - polar);

  // Erosion: billowy worley-fbm, fine fbm and wind-drawn fibres carve the cover from its thin edges inward.
  vec3 u = s * 3.2 + o;
  float billow = (1.0 - worley(u * 12.0).x) * 0.4 + (1.0 - worley(u * 27.0).x) * 0.28
    + (1.0 - worley(u * 60.0).x) * 0.2 + (1.0 - worley(u * 130.0).x) * 0.12;
  float fibres = fbm(vec3(p.x * 14.0, flowLat * 42.0, p.z * 14.0) + o + 7.0, 5) + 0.5;
  float gaps = (1.0 - (billow * 0.5 + (fbm(u * 14.0 + 90.0, 7) + 0.5) * 0.3 + fibres * 0.2)) * 0.8;
  float dens = clamp((cover - gaps) / (1.0 - gaps), 0.0, 1.0);
  // Tops: broad domes carrying the smaller lumps.
  dens *= 0.42 + 0.33 * billow + 0.25 * (1.0 - worley(u * 5.0).x);

  // Trade-wind cumulus: clustered small puffs in the clear air.
  vec2 puff = worley(s * 190.0 + o);
  float cluster = smoothstep(0.0, 0.2, fbm(s * 5.0 + o + 50.0, 4) * 2.0) * smoothstep(-0.05, 0.15, fbm(s * 34.0 + o + 55.0, 4));
  float field = cluster * (1.0 - smoothstep(0.1, 0.5, cover)) * (1.0 - smoothstep(35.0, 50.0, alat));
  dens = max(dens, smoothstep(0.5, 0.1, puff.x) * smoothstep(0.2, 0.9, puff.y) * field * 0.45);

  // Cirrus: feathery wind-drawn streak patches high over the fronts' flanks.
  float veil = smoothstep(0.0, 0.35, fbm(p * 2.4 + o + 71.0, 4) * 2.0) * (0.4 + 0.6 * midBand);
  dens = max(dens, veil * smoothstep(0.5, 0.85, fibres) * (0.5 + strands) * 0.22);
  return clamp(dens * eye, 0.0, 1.0);
}
`;
