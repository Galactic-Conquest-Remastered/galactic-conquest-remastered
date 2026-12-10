// Runtime materials for baked planets: lit surface with aerial perspective, and the limb halo shell.
import { AdditiveBlending, BackSide, Color, LinearSRGBColorSpace, ShaderMaterial, Vector3, type WebGLRenderer } from "three";
import { NOISE_GLSL } from "../shaders/noise";
import { sharedUniforms } from "../sceneShared";
import { ShipShadows } from "../scene/ShipShadows";
import { ATMOSPHERE_GLSL } from "./glsl/atmosphere";
import { MultiScatterTable } from "./MultiScatterTable";
import type { PlanetBake } from "./PlanetBaker";
import type { PlanetTuning } from "../model/types.js";
import type { PlanetRecipe } from "./PlanetRecipe";

const VERT = /* glsl */ `
uniform vec3 uSunDir;
varying vec3 vObj;
varying vec3 vCamObj;
varying vec3 vSunObj;
varying vec3 vWorld;

void main() {
  vObj = position;
  vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
  mat4 inv = inverse(modelMatrix);
  vCamObj = (inv * vec4(cameraPosition, 1.0)).xyz;
  vSunObj = normalize((inv * vec4(uSunDir, 0.0)).xyz);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const SURFACE_FRAG = /* glsl */ `
uniform float uTime;
uniform samplerCube uAlbedo;
uniform samplerCube uRelief;
uniform samplerCube uClouds;
// Sharper bake of the same planet, faded in over uSharpMix (0 = only the base bake is read).
uniform samplerCube uAlbedoSharp;
uniform samplerCube uReliefSharp;
uniform samplerCube uCloudsSharp;
uniform float uSharpMix;
uniform float uCloudSpin;
uniform float uCloudHeight;
uniform float uCloudShadow;
uniform float uCloudSelfShadow;
uniform float uCloudBump;
uniform float uCloudBumpStep;
// Angular size (radians) of one texel of the cloud bake on screen.
uniform float uCloudTexel;
uniform float uCloudSolidity;
uniform float uCloudOpacity;
uniform float uWaterRough;
uniform vec3 uLightsColor;
uniform float uLightsPower;
uniform float uLightsDay;
uniform int uDebug;
uniform vec3 uSunDir;
uniform int uShipShadowCount;
uniform vec4 uShipShadow[16];
uniform sampler2DShadow uSunShadowMap;
uniform mat4 uSunShadowMatrix;
uniform float uSunShadowOn;
uniform float uSunShadowSoft;

varying vec3 vObj;
varying vec3 vCamObj;
varying vec3 vSunObj;
varying vec3 vWorld;

${ATMOSPHERE_GLSL}
${NOISE_GLSL}

// Rotates a point around the Y axis.
vec3 rotY(vec3 p, float a) {
  float c = cos(a);
  float s = sin(a);
  return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z);
}

// Cloud-layer lookup direction; the layer drifts against the surface.
vec3 cloudDir(vec3 p) {
  return rotY(p, -uTime * uCloudSpin);
}

// Lookup direction for an equal-angle baked cubemap (PlanetBaker faceDir): the major axis stays at +-1 and
// the two minor ones go through atan, so the hardware lands on the texel the bake wrote for this direction.
vec3 eacDir(vec3 d) {
  vec3 a = abs(d);
  return atan(d / max(a.x, max(a.y, a.z))) * (4.0 / PI);
}

// Cloud cover at a surface direction.
float cloudAt(vec3 p) {
  vec3 d = eacDir(cloudDir(normalize(p)));
  float c = texture(uClouds, d).r;
  return uSharpMix > 0.0 ? mix(c, texture(uCloudsSharp, d).r, uSharpMix) : c;
}

// Baked albedo at a surface direction, crossfaded toward the sharp bake while it fades in.
vec4 albedoAt(vec3 s) {
  vec3 d = eacDir(s);
  vec4 a = texture(uAlbedo, d);
  return uSharpMix > 0.0 ? mix(a, texture(uAlbedoSharp, d), uSharpMix) : a;
}

// Baked relief at a surface direction, crossfaded toward the sharp bake while it fades in.
vec4 reliefAt(vec3 s) {
  vec3 d = eacDir(s);
  vec4 r = texture(uRelief, d);
  return uSharpMix > 0.0 ? mix(r, texture(uReliefSharp, d), uSharpMix) : r;
}

// Share of the map sun that reaches a world point past the hulls: soft Vogel-disk taps of the hull shadow map.
float hullSunLight(vec3 world, float spin) {
  if (uSunShadowOn < 0.5) return 1.0;
  vec4 sc = uSunShadowMatrix * vec4(world, 1.0);
  vec3 c = sc.xyz / sc.w;
  if (c.x <= 0.0 || c.x >= 1.0 || c.y <= 0.0 || c.y >= 1.0 || c.z >= 1.0) return 1.0;
  float lit = 0.0;
  for (int i = 0; i < 16; i++) {
    float r = sqrt((float(i) + 0.5) / 16.0) * uSunShadowSoft;
    float a = float(i) * 2.3999632 + spin;
    lit += texture(uSunShadowMap, vec3(c.xy + vec2(cos(a), sin(a)) * r, c.z - 0.002));
  }
  return lit / 16.0;
}

// GGX normal distribution for a roughness.
float ggxD(float ndh, float rough) {
  float a2 = pow(rough, 4.0);
  float dd = ndh * ndh * (a2 - 1.0) + 1.0;
  return a2 / (PI * dd * dd);
}

// Tangent frame around a unit direction.
void tangentFrame(vec3 s, out vec3 t1, out vec3 t2) {
  vec3 up = abs(s.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  t1 = normalize(cross(up, s));
  t2 = cross(s, t1);
}

void main() {
  vec3 s = normalize(vObj);
  vec3 L = normalize(vSunObj);
  vec3 ro = vCamObj;
  vec3 rd = normalize(vObj - vCamObj);
  vec3 V = -rd;

  vec4 A = albedoAt(s);
  vec3 albedo = A.rgb * A.rgb;
  float water = A.a;
  vec4 R = reliefAt(s);
  vec3 n = normalize(R.xyz * 2.0 - 1.0);
  float lights = R.a;

  float foot = length(fwidth(s));
  float grain = 1.0 - smoothstep(0.0008, 0.003, foot);
  if (grain > 0.0) {
    float g = snoise(s * 160.0 + 7.0) * 0.6 + snoise(s * 340.0) * 0.4;
    albedo *= 1.0 + 0.1 * g * grain * (1.0 - water);
  }

  vec3 t1;
  vec3 t2;
  tangentFrame(s, t1, t2);
  // A step shorter than a texel would read the bake's bilinear facets as relief.
  float e = max(uCloudBumpStep, 1.14 * uCloudTexel);
  float c = cloudAt(s);
  float c1 = cloudAt(s + t1 * e);
  float c2 = cloudAt(s + t2 * e);
  vec3 nc = normalize(s - uCloudBump * ((c1 - c) * t1 + (c2 - c) * t2) / e);
  float mu = dot(s, L);
  vec3 lt = L - s * mu;
  float sunward = cloudAt(s + lt * (uCloudHeight / max(mu, 0.25)));
  float shade = 1.0 - uCloudShadow * sunward;

  vec3 sunG = sunAt(s * 1.002, L);
  vec3 nn = normalize(mix(n, s, water));
  float ndl = max(dot(nn, L), 0.0);
  float ndv = max(dot(s, V), 1e-3);
  float nl = max(mu, 0.0);
  vec3 H = normalize(L + V);
  float ndh = max(dot(s, H), 0.0);
  float vdh = max(dot(V, H), 0.0);
  float a = uWaterRough * uWaterRough;
  // Sharp sun glint over a wide soft sheen, as wind-roughened open sea shows from orbit.
  float D = mix(ggxD(ndh, uWaterRough), ggxD(ndh, min(uWaterRough * 2.2, 0.75)), 0.45);
  float k = a * 0.5;
  float G = nl / (nl * (1.0 - k) + k) * ndv / (ndv * (1.0 - k) + k);
  float F = 0.02 + 0.98 * pow(1.0 - vdh, 5.0);
  float glint = D * G * F / (4.0 * ndv) * water;
  vec3 sky = vec3(0.025, 0.06, 0.14) * smoothstep(-0.15, 0.4, mu);
  float fv = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  vec3 col = (albedo / PI * ndl + glint) * sunG * shade + uSunPower * sky * (fv * water + albedo * 0.25);

  vec3 sunC = sunAt(s * (1.0 + uCloudHeight), L);
  float cl = clamp(dot(nc, L) * 0.8 + 0.2, 0.0, 1.0) * smoothstep(-0.12, 0.06, mu);
  // Cloud tops near the terminator catch the low, reddened sun; toward the limb the view crosses more of each
  // cloud, so they read brighter.
  vec3 dusk = mix(vec3(1.0, 0.6, 0.48), vec3(1.0), smoothstep(0.0, 0.3, mu));
  cl *= 1.0 + 0.3 * pow(1.0 - ndv, 3.0);
  if (uCloudSelfShadow > 0.0) {
    // Low cloud between the tops sees less sky.
    cl *= 0.72 + 0.28 * smoothstep(0.3, 0.9, c);
#ifdef CLOUD_SUN_MARCH
    // Cover doubles as cloud-top height. March from this top toward the sun: cloud that stands above the ray
    // on the way shades it, nearer cloud harder.
    float run = uCloudHeight * (1.0 - c) / max(mu, 0.2);
    float occluded = 0.0;
    for (int i = 1; i <= 10; i++) {
      float t = float(i) / 10.0;
      float above = cloudAt(s + lt * (run * t)) - (c + (1.0 - c) * t);
      occluded = max(occluded, smoothstep(0.0, 0.15, above) * (1.0 - 0.4 * t));
    }
    cl *= 1.0 - uCloudSelfShadow * occluded;
#endif
  }
  vec3 cloud = 0.9 / PI * sunC * dusk * cl + uSunPower * sky * 0.35;
  // Thin cloud is see-through; even the densest decks leave some surface showing.
  float cloudAlpha = min(pow(c, 1.35) * uCloudSolidity, 1.0) * uCloudOpacity;
  col = mix(col, cloud, cloudAlpha);

  // Hulls block the same sun the globe uses (shadow map), plus soft ambient occlusion right under each hull.
  float occl = 1.0;
  for (int i = 0; i < 16; i++) {
    if (i >= uShipShadowCount) break;
    vec4 ship = uShipShadow[i];
    float dist = length(ship.xyz - vWorld);
    occl *= 1.0 - 0.3 * (1.0 - smoothstep(ship.w * 0.15, ship.w * 0.9, dist));
  }
  float sunLit = hullSunLight(vWorld, ign(gl_FragCoord.xy) * 6.2831853);
  col *= mix(1.0, sunLit, 0.82 * smoothstep(-0.02, 0.1, mu)) * occl;

  float night = 1.0 - smoothstep(-0.08, 0.12, mu);
  col += uLightsColor * uLightsPower * lights * mix(uLightsDay, 1.0, night) * (1.0 - 0.85 * c);

  vec2 tA = raySphere(ro, rd, uAtmoTop);
  vec3 trans;
  // Multiple scattering only near the limb: over the open disk it would haze the surface blue.
  float msLimb = MS_STRENGTH * pow(1.0 - ndv, 4.0);
  vec3 scat = inscatter(ro, rd, max(tA.x, 0.0), length(vObj - ro), L, ign(gl_FragCoord.xy), msLimb, trans);
  gl_FragColor = vec4(present(col * trans + scat), 1.0);
  if (uDebug == 1) gl_FragColor = vec4(A.rgb, 1.0);
  if (uDebug == 2) gl_FragColor = vec4(vec3(c), 1.0);
  if (uDebug == 3) gl_FragColor = vec4(R.rgb, 1.0);
  if (uDebug == 4) gl_FragColor = vec4(vec3(water), 1.0);
}
`;

const HALO_FRAG = /* glsl */ `
varying vec3 vObj;
varying vec3 vCamObj;
varying vec3 vSunObj;

${ATMOSPHERE_GLSL}

// Strength (per unit Rayleigh depth) and planet-unit width of the bright line on the limb.
const float LIMB_LINE = 0.35;
const float LIMB_LINE_WIDTH = 0.004;

void main() {
  vec3 ro = vCamObj;
  vec3 rd = normalize(vObj - vCamObj);
  vec3 L = normalize(vSunObj);
  float b = length(ro + rd * dot(-ro, rd));
  vec2 tA = raySphere(ro, rd, uAtmoTop);
  if (tA.y <= 0.0) discard;
  // Drawn on the shell's back faces, so the depth test hides it on every sample the surface covers and the
  // surface's own antialiased edge is the only seam. Rays inside the disk only reach the edge samples the surface
  // misses, so they take the full grazing path like the sky just outside, instead of a dim half path.
  float t1 = tA.y;
  vec3 trans;
  vec3 scat = inscatter(ro, rd, max(tA.x, 0.0), t1, L, ign(gl_FragCoord.xy), MS_STRENGTH, trans);
  // Thin crisp line hugging the lit limb: the dense bottom of the air seen edge-on, in the air's own color.
  vec3 close = ro + rd * dot(-ro, rd);
  float lit = smoothstep(-0.2, 0.3, dot(close / max(b, 1e-4), L));
  scat += uSunPower * LIMB_LINE * (uBetaR * uHr) * exp(-max(b - 1.0, 0.0) / LIMB_LINE_WIDTH) * lit;
  gl_FragColor = vec4(present(scat), 1.0);
}
`;

/** Surface and halo materials for one baked planet. */
export type PlanetMaterials = { surface: ShaderMaterial; halo: ShaderMaterial };

// Atmosphere uniforms derived from a recipe, plus its multiple-scattering table when drawn; shared by both materials.
function atmosphereUniforms(gl: WebGLRenderer, recipe: PlanetRecipe, multiScatter: boolean) {
  const a = recipe.atmosphere;
  const [r, g, b] = a.rayleighDepth;
  // Neutral white for noon sunlight after the zenith path, normalized to green.
  const white = new Vector3(Math.exp(r - g), 1, Math.exp(b - g));
  const uniforms = {
    uWhiteBalance: { value: white },
    uAtmoTop: { value: a.top },
    uHr: { value: a.rayleighHeight },
    uHm: { value: a.mieHeight },
    uBetaR: { value: new Vector3(r, g, b).divideScalar(a.rayleighHeight) },
    uBetaM: { value: a.mieDepth / a.mieHeight },
    uMieG: { value: a.mieG },
    uSunPower: { value: recipe.sunPower },
    uExposure: { value: recipe.exposure },
  };
  if (!multiScatter) return uniforms;
  return { ...uniforms, uMultiScatter: { value: MultiScatterTable.instance.texture(gl, recipe, uniforms) } };
}

/** Options for createPlanetMaterials. */
export type PlanetMaterialOptions = {
  /** Lab-only: 1-4 shows a raw baked layer. */
  debugLayer?: number;
  tuning?: PlanetTuning;
  /** High fidelity planets: draws the per-frame extras, the multiple-scattering haze and the clouds' sun march. Default on. */
  highFidelity?: boolean;
};

/** Builds the runtime materials for a recipe and its bake. */
export function createPlanetMaterials(
  gl: WebGLRenderer,
  recipe: PlanetRecipe,
  bake: PlanetBake,
  { debugLayer = 0, tuning, highFidelity = true }: PlanetMaterialOptions = {},
): PlanetMaterials {
  const atmo = atmosphereUniforms(gl, recipe, highFidelity);
  const defines: Record<string, string> = highFidelity ? { MULTI_SCATTER: "" } : {};
  // The march reads the cloud bake ten more times per pixel, so only recipes that shade their clouds compile it.
  const sunMarch = highFidelity && (recipe.clouds.selfShadow ?? 0) > 0;
  const surface = new ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: SURFACE_FRAG,
    defines: sunMarch ? { ...defines, CLOUD_SUN_MARCH: "" } : defines,
    uniforms: {
      ...sharedUniforms,
      ...atmo,
      uAlbedo: { value: bake.albedo },
      uRelief: { value: bake.relief },
      uClouds: { value: bake.clouds },
      uAlbedoSharp: { value: bake.albedo },
      uReliefSharp: { value: bake.relief },
      uCloudsSharp: { value: bake.clouds },
      uSharpMix: { value: 0 },
      uCloudSpin: { value: recipe.clouds.spin },
      uCloudHeight: { value: recipe.clouds.height },
      uCloudShadow: { value: recipe.clouds.shadow },
      uCloudSelfShadow: { value: recipe.clouds.selfShadow ?? 0 },
      uCloudBump: { value: recipe.clouds.bump },
      uCloudBumpStep: { value: recipe.clouds.bumpStep ?? 0.0035 },
      uCloudTexel: { value: Math.PI / 2 / bake.cloudTexels },
      uCloudSolidity: { value: recipe.clouds.solidity ?? 1 },
      uCloudOpacity: { value: tuning?.clouds ?? recipe.clouds.opacity ?? 0.72 },
      uWaterRough: { value: recipe.ocean.roughness },
      uLightsColor: { value: new Color().setStyle(recipe.lights.hex, LinearSRGBColorSpace) },
      uLightsPower: { value: tuning?.lights ?? recipe.lights.power },
      uLightsDay: { value: recipe.lights.day ?? 0 },
      uDebug: { value: debugLayer },
      uShipShadowCount: ShipShadows.instance.count,
      uShipShadow: ShipShadows.instance.data,
      uSunShadowMap: ShipShadows.instance.sunMap,
      uSunShadowMatrix: ShipShadows.instance.sunMatrix,
      uSunShadowOn: ShipShadows.instance.sunOn,
      uSunShadowSoft: ShipShadows.instance.sunSoft,
    },
    depthWrite: true,
  });
  const halo = new ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: HALO_FRAG,
    defines,
    uniforms: { uSunDir: sharedUniforms.uSunDir, ...atmo },
    transparent: true,
    depthWrite: false,
    side: BackSide,
    blending: AdditiveBlending,
  });
  return { surface, halo };
}
