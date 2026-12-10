// Procedural loose multi-arm spiral under the map: creamy core, dusty inner spirals, broken blue star-cloud arms, rim fragments;
// its alpha dims what lies behind the disk in the same pass. With HD_GALAXY defined (Galaxy core: Detailed) the core gets a
// dense clumped star crowd, tight dust spirals and patches, a white-gold nucleus and pink knots. With CORE_STARS defined
// (Galaxy core: Stars) the plain core keeps its smooth glow and only gains the star crowd, fading in as the map zooms in.
import { SPACE_NOISE_GLSL } from "./spaceNoise";

export const GALAXY_VERT = /* glsl */ `
varying vec2 vWorld;

void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

// Disk structure shared by the emission pass and the absorption pass, so both see the same arms and dust.
const GALAXY_FIELD_GLSL = /* glsl */ `
uniform float uTime;
uniform float uSpin;
uniform float uSize;
uniform vec2 uCenter;

varying vec2 vWorld;

${SPACE_NOISE_GLSL}

struct GalaxyField {
  vec2 qs;
  float px;
  float pxs;
  float r;
  float arms;
  float armMask;
  float clump;
  float fine;
  float bulge;
  float coreHalo;
  float disk;
  float halo;
  float dust;
  float debris;
  float groups;
};

// Samples core, arms, dust and rim debris at this fragment, in galaxy-relative units so a larger map keeps the same look.
GalaxyField galaxyField() {
  GalaxyField g;
  float px = length(fwidth(vWorld)) * 0.7;
  float a = uTime * uSpin;
  vec2 q = mat2(cos(a), -sin(a), sin(a), cos(a)) * (vWorld - uCenter);
  float unit = uSize / 198.0;
  g.qs = q / unit;
  g.px = px;
  g.pxs = px / unit;
  vec2 n = q / uSize;
  g.r = length(n);
  float r = g.r;

  // Two warp scales: broad bends plus finer kinks, so arms wander like a real flocculent spiral.
  vec2 warp = vec2(fbm(g.qs, 0.014, g.pxs), fbm(g.qs + 19.0, 0.014, g.pxs)) - 0.5;
  vec2 kink = vec2(fbm3(g.qs + 5.0, 0.05), fbm3(g.qs - 13.0, 0.05)) - 0.5;
  vec2 nw = n + warp * 0.09 + kink * 0.025;
  float theta = atan(nw.y, nw.x);
  float lr = log(max(length(nw), 0.004));

  // Two main arms plus a looser third set at a different pitch: many arms, none perfectly regular.
  float phaseA = 2.0 * theta - 3.6 * lr;
  float phaseB = 3.0 * theta - 4.8 * lr + 1.7 + warp.x * 4.0;
  float crestA = 0.5 + 0.5 * cos(phaseA);
  float crestB = 0.5 + 0.5 * cos(phaseB);
  float armA = pow(crestA, 3.0) + pow(crestA, 1.2) * 0.18;
  float armB = pow(crestB, 4.0) * 0.6;
  // One extra thick arm (m = 1) wound like the others; its outer part sweeps out of the left side (world -x, theta = pi near r = 0.4).
  float phaseC = theta - 1.8 * lr + 1.49;
  float crestC = 0.5 + 0.5 * cos(phaseC);
  // pow 12 on a one-armed crest gives the same angular width as pow 3 on the two-armed set.
  float armC = pow(crestC, 12.0) * 1.15 * smoothstep(0.1, 0.22, r) * smoothstep(0.6, 0.44, r);

  float inner = smoothstep(0.035, 0.13, r);
  float outer = smoothstep(0.56, 0.36, r);
  // Arms break into segments, more so toward the rim.
  float seg = smoothstep(0.3, 0.68, fbm(g.qs + 41.0, 0.03, g.pxs));
  float broken = mix(1.0, seg, smoothstep(0.12, 0.38, r) * 0.85);
  g.arms = max(max(armA, armB) * inner * outer * broken, armC * mix(1.0, seg, 0.2));
  g.armMask = max(armA * inner * outer * broken, armC * mix(1.0, seg, 0.2));

  g.clump = fbm(g.qs, 0.11, g.pxs);
  g.fine = fbm(g.qs + 7.0, 0.5, g.pxs);

  // Big creamy core: a soft bulge and a wide warm halo, only a hint of a bar.
  vec2 bq = mat2(0.8, 0.6, -0.6, 0.8) * n;
  float bar = exp(-pow(length(bq / vec2(0.07, 0.04)), 1.6)) * 0.25;
#ifdef HD_GALAXY
  g.bulge = exp(-pow(r / 0.034, 1.0)) * 1.15 + bar;
#else
  g.bulge = exp(-pow(r / 0.045, 1.05)) + bar;
#endif
  g.coreHalo = exp(-r / 0.11);
  g.disk = exp(-r / 0.2);
  g.halo = exp(-r / 0.36) * smoothstep(0.7, 0.3, r);

  // Detached star-cloud fragments just past the arm tips.
  float band = smoothstep(0.36, 0.46, r) * smoothstep(0.66, 0.5, r);
  g.debris = smoothstep(0.58, 0.85, fbm(g.qs - 77.0, 0.035, g.pxs)) * band * (0.4 + 0.8 * crestA);

  // Brown dust spirals hug the inner edge of each arm and fray into filaments near the core.
  float laneA = pow(0.5 + 0.5 * cos(phaseA + 0.75), 5.0);
  float laneB = pow(0.5 + 0.5 * cos(phaseB + 0.7), 6.0) * 0.6;
  float filament = smoothstep(0.38, 0.85, ridged(g.qs + warp * 16.0, 0.12, g.pxs));
  float laneC = pow(0.5 + 0.5 * cos(phaseC + 0.4), 30.0) * 0.7 * smoothstep(0.1, 0.2, r);
  float lanes = max(max(laneA, laneB), laneC) * (0.3 + 1.0 * filament);
  g.dust = clamp(lanes * smoothstep(0.02, 0.07, r) * smoothstep(0.42, 0.14, r), 0.0, 1.0);

  // Star groups mottle the core's glow and stars; an even 0.5 leaves the glow smooth.
  g.groups = 0.5;
#ifdef HD_GALAXY
  // Core dust (M51, Milky Way center): tight spirals winding into the nucleus plus ragged patches and filaments.
  if (r < 0.12) {
    float laneD = pow(0.5 + 0.5 * cos(2.0 * theta - 4.5 * lr + 0.9), 4.0);
    float patches = smoothstep(0.5, 0.78, fbm(g.qs + 23.0, 0.3, g.pxs));
    float coreDust = (laneD * (0.3 + 0.9 * filament) + patches * 0.5) * smoothstep(0.012, 0.035, r) * smoothstep(0.12, 0.045, r);
    g.dust = clamp(max(g.dust, coreDust), 0.0, 1.0);
  }
  // Star groups: the core's stars and glow clump into crowds instead of spreading evenly.
  if (r < 0.24) g.groups = smoothstep(0.32, 0.78, fbm(g.qs + 211.0, 0.4, g.pxs));
#endif
  return g;
}

// Resolves a knot into its own stars: a tight group of pixel-sized points on the knot's spot, fading in as the blob fades out.
vec3 knotStars(vec2 qs, float cell, float density, float pxs, float fadeFrom, float fadeTo) {
  vec2 g = qs / cell;
  vec2 id = floor(g);
  vec2 pos = vec2(hash21(id + 2.7), hash21(id + 5.9)) * 0.6 + 0.2;
  float d = length(fract(g) - pos);
  // Same cell, position, keep rule, size and opacity as knots(), with a wider skirt so the cluster has a halo of members.
  vec2 look = knotVariety(id);
  float mask = exp(-d * d * 18.0 / (look.x * look.x)) * look.y * step(hash21(id + 11.0), density);
  if (mask < 0.002) return vec3(0.0);
  float onScreen = 0.16 * cell / pxs;
  float resolve = smoothstep(fadeFrom * 0.6, fadeTo, onScreen);
  // Member grids sized so members are already a few pixels apart while the blob is fading (finer ones join closer in).
  vec3 members = starLayer(qs + 17.0, cell * 0.12, 0.9, pxs) * 1.3 + starLayer(qs - 29.0, cell * 0.05, 0.85, pxs);
  return members * vec3(0.8, 0.9, 1.0) * mask * resolve;
}

// Keeps a round knot only while it is small on screen; up close it breaks into ragged gas and fades out.
float farKnot(float k, vec2 qs, float cell, float pxs, float fadeFrom, float fadeTo) {
  // Most pixels hold no knot; skip the ragged-gas noise there.
  if (k < 0.002) return 0.0;
  float onScreen = 0.16 * cell / pxs;
  float ragged = smoothstep(0.3, 0.8, fbm(qs * (4.0 / cell) + cell, 1.0, pxs * (4.0 / cell)));
  float shape = mix(1.0, ragged, smoothstep(6.0, 18.0, onScreen));
  return k * shape * (1.0 - smoothstep(fadeFrom, fadeTo, onScreen));
}
`;

export const GALAXY_FRAG = /* glsl */ `
uniform float uExposure;

${GALAXY_FIELD_GLSL}

void main() {
  GalaxyField g = galaxyField();
  vec2 qs = g.qs;
  float pxs = g.pxs;
  float r = g.r;

  // Arms are granular star clouds: high-contrast clumps over a faint continuous ribbon.
  float clouds = pow(smoothstep(0.38, 0.85, g.clump), 1.4);
  float armLight = g.arms * (0.18 + 1.5 * clouds) * (0.65 + 0.7 * g.fine);
  float armEnv = mix(1.0, 0.6, smoothstep(0.08, 0.5, r));
  // Haze is for the wide view. Once planets are big on screen it sinks to about half and the arm clouds resolve into
  // point stars (below), so the disk never washes out planets or names. px is world units per pixel, so this follows the map's zoom, not galaxy size.
  float near = 1.0 - smoothstep(0.025, 0.075, g.px);
  float haze = mix(1.0, 0.52, near);
  float coreHaze = mix(1.0, 0.72, near);

#ifdef HD_GALAXY
  // White-gold nucleus warming to amber in the bulge.
  vec3 coreCol = mix(vec3(1.0, 0.97, 0.9), vec3(1.0, 0.74, 0.46), smoothstep(0.0, 0.1, r));
#else
  vec3 coreCol = mix(vec3(1.0, 0.95, 0.86), vec3(1.0, 0.76, 0.56), smoothstep(0.0, 0.12, r));
#endif
  vec3 diskCol = vec3(0.6, 0.64, 0.74);
  // Arms are beige near the core and blue-white star clouds further out.
  vec3 armCol = mix(vec3(0.95, 0.82, 0.68), vec3(0.62, 0.76, 1.0), smoothstep(0.07, 0.22, r));
  // The halo glow is mottled by the star groups, so the bulge reads as a crowd rather than a smooth haze.
  vec3 col = coreCol * (g.bulge * 1.0 + g.coreHalo * 0.32 * (0.55 + 0.9 * g.groups)) * coreHaze;
  col += diskCol * g.disk * 0.1 * (0.6 + 0.8 * g.fine) * haze;
  col += vec3(0.5, 0.56, 0.7) * g.halo * 0.03;
  col += armCol * armLight * armEnv * 0.9 * haze;
  col += vec3(0.6, 0.74, 1.0) * g.debris * (0.3 + 1.2 * clouds) * 0.38 * haze;

  // Young blue clusters and pink star-forming knots ride the arm crests; both soften away up close. From afar each knot
  // is a soft dot; knotVariety keeps most of them small and faint so the field does not read as noise.
  float youngBig = 0.34 * g.arms;
  float youngSmall = 0.3 * g.arms;
  float young = farKnot(knots(qs + 1.7, 1.2, youngBig), qs, 1.2, pxs, 3.0, 9.0)
    + farKnot(knots(qs - 4.1, 0.55, youngSmall), qs, 0.55, pxs, 3.0, 9.0) * 0.7;
  col += vec3(0.7, 0.82, 1.0) * young * 0.5 * armEnv;
  // As those blobs fade, the same spots resolve into star clusters instead of vanishing.
  col += (knotStars(qs + 1.7, 1.2, youngBig, pxs, 3.0, 9.0)
    + knotStars(qs - 4.1, 0.55, youngSmall, pxs, 3.0, 9.0) * 0.8) * 1.4;
  float hii = farKnot(knots(qs + 3.0, 4.2, 0.16 * g.armMask), qs, 4.2, pxs, 18.0, 60.0);
  col += vec3(1.0, 0.4, 0.55) * hii * 0.18 * armEnv;

#ifdef HD_GALAXY
  // Around the core: pink star-forming knots and faint red gas on the inner spirals (M51).
  float ring = smoothstep(0.035, 0.065, r) * smoothstep(0.14, 0.09, r);
  if (ring > 0.0) {
    float pink = farKnot(knots(qs - 7.7, 0.9, 0.06 * ring * (0.3 + g.arms)), qs, 0.9, pxs, 3.0, 12.0);
    col += vec3(1.0, 0.36, 0.5) * pink * 0.4;
    float gas = smoothstep(0.5, 0.8, fbm(qs + 300.0, 0.09, pxs));
    col += vec3(0.85, 0.28, 0.32) * gas * ring * 0.1 * haze;
  }
#endif

#if defined(HD_GALAXY) || defined(CORE_STARS)
  // Core star crowd: dense yellow-white stars clumped in groups, thickest at the nucleus, thinning outward and hidden by dust.
  float coreDen = clamp(g.bulge * 1.1 + g.coreHalo * 0.7, 0.0, 1.0) * smoothstep(0.24, 0.12, r);
#ifdef CORE_STARS
  // The plain core keeps its clean glow from afar: the crowd fades in only as the map zooms in toward it.
  coreDen *= 1.0 - smoothstep(0.05, 0.14, g.px);
#endif
  if (coreDen > 0.0) {
#ifdef HD_GALAXY
    float groups = g.groups;
#else
    // Only the stars clump into groups here; the glow under them stays smooth.
    float groups = smoothstep(0.32, 0.78, fbm(qs + 211.0, 0.4, pxs));
#endif
    float den = coreDen * (0.2 + 0.8 * groups) * (1.0 - g.dust * 0.85);
    vec3 cs = starLayer(qs + 101.0, 0.06, den, pxs)
      + starLayer(qs - 143.0, 0.12, den, pxs) * 1.1
      + starLayer(qs + 177.0, 0.25, den * 0.9, pxs) * 1.25
      + starLayer(qs - 59.0, 0.55, den * 0.7, pxs) * 1.4
      + starLayer(qs + 233.0, 1.2, den * 0.5, pxs) * 1.6;
    cs = mix(cs, dot(cs, vec3(0.33)) * vec3(1.0, 0.9, 0.72), 0.6);
    col += cs * (0.6 + 1.4 * coreDen);
    // A few tight bright clusters in the core: glow from afar, resolving into their stars up close.
    float clusterDen = 0.45 * coreDen * (0.4 + 0.6 * groups);
    col += vec3(1.0, 0.9, 0.74) * farKnot(knots(qs + 8.3, 1.6, clusterDen), qs, 1.6, pxs, 3.0, 9.0) * 0.45;
    col += knotStars(qs + 8.3, 1.6, clusterDen, pxs, 3.0, 9.0) * vec3(1.25, 1.05, 0.8);
  }
#endif

  // Up close the arm clouds resolve into their own stars: dense pixel points stippled by the same clump pattern and tinted
  // like the arm, so the arms keep their shape as the haze sinks instead of reading as plain background sky.
  if (near > 0.0) {
    float cloudDen = smoothstep(0.22, 0.95, armLight * armEnv + g.debris * clouds);
    vec3 cs = starLayer(qs + 63.0, 0.2, cloudDen, pxs)
      + starLayer(qs - 91.0, 0.34, cloudDen, pxs)
      + starLayer(qs + 133.0, 0.58, cloudDen * 0.85, pxs);
    cs = mix(cs, dot(cs, vec3(0.33)) * armCol * 1.15, 0.55);
    col += cs * near * (0.3 + 2.4 * cloudDen);
  }

  // Dust darkens and browns what it covers.
  col *= mix(vec3(1.0), vec3(0.34, 0.25, 0.2), g.dust * 0.8);

  // Sparkle: resolved stars crowd the arm clouds and the core, thin between arms.
  float crowd = clamp(g.arms * (0.4 + 1.2 * clouds) + g.debris * clouds + g.bulge * 1.5 + g.coreHalo * 0.5 + g.disk * 0.15, 0.0, 1.0);
  float sky = 0.1 + 0.9 * crowd;
  sky *= smoothstep(0.75, 0.42, r) * 0.85 + 0.15;
  vec3 s = starLayer(qs - 51.0, 0.08, 0.36 * sky, pxs) * 0.55;
  s += starLayer(qs, 0.24, 0.48 * sky, pxs) * 0.8;
  s += starLayer(qs + 31.0, 0.8, 0.55 * sky, pxs) * 1.05;
  s += starLayer(qs + 77.0, 2.3, 0.55 * sky, pxs) * 1.3;
  s += starLayer(qs - 13.0, 6.5, 0.6 * sky, pxs) * 1.7;
  // Arm stars lean blue-white like young populations.
  s = mix(s, vec3(dot(s, vec3(0.33))) * vec3(0.78, 0.88, 1.0), smoothstep(0.1, 0.3, r) * 0.6);
  col += s * 0.6 * (1.0 - g.dust * 0.7);

  float lum = dot(col, vec3(0.3, 0.55, 0.15));
#ifdef HD_GALAXY
  col = mix(vec3(lum), col, 1.12) * uExposure;
#else
  col = mix(vec3(lum), col, 1.05) * uExposure;
#endif

  col *= smoothstep(0.72, 0.52, r);
  // Alpha is the disk's opacity: with premultiplied blending (dst * (1 - a) + col) the same pass dims far stars and gas behind it.
  float body = g.bulge + g.coreHalo * 0.5 + g.disk * 0.3 + g.arms * 0.35 * (0.5 + g.clump) + g.debris * 0.3 + g.dust * 0.45;
  float absorb = clamp(body, 0.0, 1.0) * 0.7 * smoothstep(0.62, 0.42, r);
  gl_FragColor = vec4(col, absorb);
}
`;
