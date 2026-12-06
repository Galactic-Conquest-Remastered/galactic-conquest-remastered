// Volcanic world (Mustafar-style): charcoal basalt with ash streaks, large crusted lava fields with hot cores and
// glowing plate cracks, fine red fissures, shield volcanoes with caldera lakes and lava rivers, red-lit haze.
import type { PlanetRecipe } from "../PlanetRecipe";

const VOLCANIC_GLSL = /* glsl */ `
// Low-frequency warp field shared by height, lava, and biomes.
vec3 lavaWarp(vec3 p) {
  return vec3(
    fbm(p + vec3(1.3, 7.1, 2.9), 4),
    fbm(p + vec3(5.2, 1.7, 8.3), 4),
    fbm(p + vec3(9.1, 3.4, 6.6), 4));
}

// Volcano cone at the nearest cell: x = cone height share, y = caldera core.
vec2 volcano(vec3 p) {
  vec2 w = worley(p * 4.0);
  float on = step(0.7, fract(w.y * 7.31));
  float d = w.x / mix(0.25, 0.45, fract(w.y * 13.7));
  return on * vec2(pow(max(1.0 - d, 0.0), 2.0), smoothstep(0.14, 0.06, d));
}

// Shield site spacing (per p unit), and the share of grid cells whose site is a shield volcano.
const float SHIELD_FREQ = 1.2;
const float SHIELD_SHARE = 0.35;
// Caldera radius as a share of the shield's radius.
const float CALDERA = 0.13;

// Offset along the surface at s from p to the nearest shield site (xyz, grid units) and that site's id (w).
// Only active sites within half a cell of the surface count, so a shield meets nothing but another shield's edge.
vec4 nearestShield(vec3 p, vec3 s) {
  vec3 i = floor(p);
  vec3 f = fract(p);
  float best = 64.0;
  vec4 site = vec4(8.0, 8.0, 8.0, 0.0);
  for (int z = -1; z <= LOOP_ONE; z++) {
    for (int y = -1; y <= LOOP_ONE; y++) {
      for (int x = -1; x <= LOOP_ONE; x++) {
        vec3 g = vec3(float(x), float(y), float(z));
        vec3 r = g + hashGrad(i + g) * 0.5 + 0.5 - f;
        float id = hashCell(i + g);
        float radial = dot(r, s);
        vec3 lateral = r - s * radial;
        float d = dot(lateral, lateral);
        if (fract(id * 7.31) < SHIELD_SHARE && abs(radial) < 0.5 && d < best) {
          best = d;
          site = vec4(lateral, id);
        }
      }
    }
  }
  return site;
}

// Big shield volcano at the nearest shield site: x = height, y = caldera (lava lake) 0..1, z = distance from the vent in
// shield radii, w = site id. grad gets the height gradient in p, so erosion stripes run downhill; toVent gets the
// offset to the vent along the surface, in grid units.
vec4 shieldVolcano(vec3 p, vec3 s, out vec3 grad, out vec3 toVent) {
  vec4 v = nearestShield(p * SHIELD_FREQ, s);
  float radius = mix(0.3, 0.45, fract(v.w * 13.7));
  toVent = v.xyz;
  float r = length(v.xyz);
  float d = r / radius;
  float k = max(1.0 - d, 0.0);
  // Irregular caldera rim.
  float caldera = smoothstep(CALDERA + 0.06, CALDERA - 0.02, d + fbm(p * 12.0 + v.w * 40.0, 4) * 0.16);
  float h = pow(k, 1.6) * 0.16 - caldera * 0.02;
  grad = (-1.6 * pow(k, 0.6) * 0.16) * (-v.xyz / max(r, 1e-4)) * (SHIELD_FREQ / radius);
  return vec4(h, caldera, d, v.w);
}

// Lava rivers out of a shield's caldera (x, 0..1, fading as they cool downhill) and the dark fresh-basalt apron
// along them (y): a few wandering radial lines, each running its own length. toVent is in shield grid units.
vec2 lavaRivers(vec3 s, vec3 p, vec4 sv, vec3 toVent) {
  const float SPOKES = 7.0;
  vec3 t1;
  vec3 t2;
  tangentFrame(s, t1, t2);
  float r = length(toVent);
  float a = atan(dot(toVent, t2), dot(toVent, t1)) * SPOKES / (2.0 * PI);
  a += fbm(p * 9.0 + sv.w * 30.0, 3) * 1.6 * sv.z;
  // Spoke index taken mod SPOKES, so the atan wrap does not split one river into two.
  float spoke = mod(floor(a + 0.5), SPOKES);
  float pick = hashCell(vec3(spoke, sv.w * 997.0, 3.0));
  float len = mix(0.45, 1.25, fract(pick * 7.1));
  float run = step(0.35, pick) * smoothstep(CALDERA, CALDERA + 0.03, sv.z) * smoothstep(len, len - 0.25, sv.z);
  float e = abs(fract(a + 0.5) - 0.5) * (2.0 * PI / SPOKES) * r;
  float river = bakeLine(e, mix(0.008, 0.003, clamp(sv.z, 0.0, 1.0))) * run;
  float apron = exp(-pow(e / 0.03, 2.0)) * step(0.35, pick) * smoothstep(CALDERA, CALDERA + 0.03, sv.z) * smoothstep(len + 0.15, len - 0.1, sv.z);
  return vec2(river * mix(1.0, 0.35, clamp(sv.z / len, 0.0, 1.0)), apron);
}

// Lava fields: x = molten share 0..1, y = heat 0..1 (hot cores deep inside a field, cooler at its shore), z = field
// interior 0..1. Fields have ragged fractal shores, a mottled crust broken into plates with glowing cracks, and thin
// fissures spreading into the basalt around them.
vec3 lavaField(vec3 s) {
  vec3 p = s * 1.1 + uSeedOff;
  vec3 q = lavaWarp(p * 0.9);
  float f = fbm(p * 1.4 + q * 1.4 + 11.0, 7);
  float inside = smoothstep(0.0, 0.22, f);
  float mottle = fbm(p * 24.0 + q * 4.0, 5);
  float core = smoothstep(0.55, 1.0, inside + mottle * 0.5);
  // Crust plates: each plate crusts over on its own, more of them toward the shore.
  vec2 plate = worleyEdge(p * 16.0 + q * 3.0 + lavaWarp(p * 10.0) * 1.4);
  float molten = smoothstep(0.4, 0.6, inside + mottle * 1.0 + (fract(plate.y * 13.1) - 0.5) * 0.6);
  float crack = (1.0 - smoothstep(0.0, 0.06, plate.x)) * smoothstep(0.05, 0.35, inside);
  float fissure = bakeLine(abs(fbm(p * 7.0 + q * 2.5 + 23.0, 5)), 0.008) * smoothstep(-0.12, 0.04, f) * (1.0 - inside);
  float heat = max(molten * mix(0.35, 1.0, core), max(crack * 0.35, fissure * 0.25));
  return vec3(max(molten, max(crack * 0.85, fissure * 0.8)), heat, inside);
}

// Elevation: eroded basalt highlands, volcano cones with sunken calderas, lava sitting low.
Terrain planetTerrain(vec3 s) {
  vec3 p = s * 1.1 + uSeedOff;
  vec3 q = lavaWarp(p * 0.9);
  float ero = erodedFbm(p * 3.0 + q, s, 8);
  vec2 v = volcano(p);
  vec4 shield = fbmd(p * 1.3 + q, 5);
  vec3 vg;
  vec3 toVent;
  vec4 sv = shieldVolcano(p, s, vg, toVent);
  float h = 0.06 + shield.x * 0.1 + ero * 0.18 + v.x * 0.12 - v.y * 0.05 + sv.x;
  // Ash gullies down the highland slopes and radial lava channels down the shield volcanoes.
  Erosion er = erosionFilter(s, shield.yzw * (1.1 * 1.3 * 0.25) + vg * (1.1 * 1.5), 12.0, 0.007, erosionMaxFreq(), 0.35);
  float lava = max(lavaField(s).x, lavaRivers(s, p, sv, toVent).x);
  return Terrain(max(h + er.h - lava * 0.01, 0.002), er.gully, er.ridge);
}

// Charcoal basalt flows by age with wind-dragged ash, black crust over the lava fields, caldera floors; molten lava
// reads red in daylight and orange-yellow in hot cores.
vec4 planetSurface(vec3 s, Terrain terrain) {
  vec3 p = s * 1.1 + uSeedOff;
  vec3 q = lavaWarp(p * 0.9);
  vec3 fresh = vec3(0.016, 0.016, 0.017);
  vec3 basalt = vec3(0.04, 0.038, 0.038);
  vec3 aged = vec3(0.1, 0.095, 0.092);
  vec3 ash = vec3(0.2, 0.195, 0.19);
  vec3 vg;
  vec3 toVent;
  vec4 sv = shieldVolcano(p, s, vg, toVent);
  vec2 rivers = lavaRivers(s, p, sv, toVent);
  vec3 lava = lavaField(s);
  // Flow age 0 fresh .. 1 old: lobed flow fields, youngest near the vents.
  float age = smoothstep(-0.2, 0.2, fbm(p * 4.0 + q * 2.5 + 31.0, 5));
  age = min(age, smoothstep(0.25, 0.85, sv.z));
  vec3 col = mix(basalt, mix(fresh, aged, age), smoothstep(-0.1, 0.1, fbm(p * 2.0 + q + 47.0, 4)));
  // Ash blown into long streaks.
  float streak = fbm(vec3(p.x * 3.0, p.y * 10.0, p.z * 3.0) + q * 3.0 + 13.0, 6) + 0.5;
  col = mix(col, ash, smoothstep(0.55, 0.85, streak) * smoothstep(-0.1, 0.2, fbm(p * 1.8 + q + 5.0, 4)) * 0.7);
  col = mix(col, fresh, max(rivers.y * 0.9, max(lava.z * 0.85, sv.y)));
  col *= 0.8 + 0.4 * (fbm(p * 45.0, 4) + 0.5);
  float lake = sv.y * smoothstep(-0.05, 0.15, fbm(p * 30.0 + 4.0, 4));
  float molten = max(lava.x, max(rivers.x, lake));
  vec3 hot = mix(vec3(0.22, 0.03, 0.01), vec3(0.85, 0.45, 0.08), smoothstep(0.75, 1.0, max(lava.y, lake * 0.8)));
  col = mix(col, hot, molten);
  return vec4(col, 0.0);
}

// Lava emission: field heat, rivers cooling on their way down the flanks, crusted lava lakes in the calderas.
float planetLights(vec3 s, Terrain terrain) {
  vec3 p = s * 1.1 + uSeedOff;
  vec3 vg;
  vec3 toVent;
  vec4 sv = shieldVolcano(p, s, vg, toVent);
  float channels = lavaRivers(s, p, sv, toVent).x * 0.7;
  float lake = sv.y * smoothstep(-0.05, 0.15, fbm(p * 30.0 + 4.0, 4)) * mix(0.4, 0.9, fract(sv.w * 29.3));
  return clamp(max(lavaField(s).y, max(channels, lake)), 0.0, 1.0);
}

// Wind-dragged ash streaks in patches.
float planetClouds(vec3 s) {
  vec3 w = s * 2.0 + uSeedOff;
  vec3 q = vec3(fbm(w, 4), fbm(w + vec3(5.2, 1.3, 2.8), 4), fbm(w + vec3(1.7, 9.2, 4.1), 4));
  float cover = smoothstep(0.0, 0.35, fbm(s * 1.2 + uSeedOff + 50.0, 4) + 0.4 * fbm(w * 1.5 + q, 3) + 0.15);
  float streak = fbm(vec3(s.x * 3.5, s.y * 9.0, s.z * 3.5) + q * 2.6, 7) + 0.5;
  return clamp(cover * smoothstep(0.45, 0.78, streak) * 0.7, 0.0, 1.0);
}
`;

export const VOLCANIC: PlanetRecipe = {
  id: "volcanic",
  bakeGlsl: VOLCANIC_GLSL,
  reliefScale: 0.13,
  atmosphere: {
    top: 1.08,
    rayleighHeight: 0.035,
    mieHeight: 0.016,
    rayleighDepth: [0.1, 0.045, 0.02],
    mieDepth: 0.05,
    mieG: 0.72,
  },
  clouds: { spin: 0, height: 0.007, shadow: 0.45, bump: 0.001 },
  ocean: { roughness: 0.5 },
  lights: { hex: "#ff2a08", power: 2.4, day: 0.85 },
  sunPower: 4,
  exposure: 1.4,
  axisTilt: 0.5,
};
