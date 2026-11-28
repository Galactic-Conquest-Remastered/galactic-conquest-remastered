// Shaders for the space around the galaxy: deep far field, parallax gas layers.
import { SPACE_NOISE_GLSL } from "./spaceNoise";

export const FAR_VERT = /* glsl */ `
varying vec2 vWorld;

void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

// Far field: a world-anchored sheet deep under the map with faint gas, dense pinpoint stars and tiny far galaxies.
export const FAR_FRAG = /* glsl */ `
uniform float uExposure;

varying vec2 vWorld;

${SPACE_NOISE_GLSL}

// Rare tilted far galaxy per world cell: warm core, bluish disk, seen as a small smudge.
vec3 farGalaxy(vec2 p, float cell, float density, float px) {
  vec2 id = floor(p / cell);
  if (hash21(id + 1.3) > density) return vec3(0.0);
  vec2 c = (id + 0.25 + vec2(hash21(id + 8.1), hash21(id + 3.9)) * 0.5) * cell;
  float rot = hash21(id + 5.5) * 6.2831;
  vec2 o = mat2(cos(rot), -sin(rot), sin(rot), cos(rot)) * (p - c);
  float h = hash21(id + 2.2);
  float size = cell * mix(0.012, 0.04, h * h);
  float tilt = mix(0.5, 0.95, hash21(id + 7.7));
  vec2 e = o / vec2(size, size * tilt);
  float rr = length(e);
  float core = exp(-rr * rr * 18.0);
  float disk = exp(-rr * 3.2) * (0.75 + 0.25 * cos(atan(e.y, e.x) * 2.0 - log(rr + 0.05) * 5.0));
  float fade = smoothstep(px * 1.5, px * 4.0, size);
  return (vec3(1.0, 0.82, 0.62) * core * 0.9 + vec3(0.62, 0.72, 1.0) * disk * 0.35) * fade;
}

void main() {
  vec2 p = vWorld;
  float px = length(fwidth(vWorld)) * 0.7;

  vec2 uv = p / 40.0;
  vec2 warp = vec2(fbm3(uv + 3.0, 0.35), fbm3(uv - 7.0, 0.35)) - 0.5;
  // Three octaves: the far gas is faint, so finer octaves cost a full-screen pass for no visible detail.
  float gas = smoothstep(0.38, 0.85, fbm3(uv + warp * 2.2, 0.55));
  float hue = fbm3(uv * 0.6 + 11.0, 0.4);
  vec3 gasCol = mix(vec3(0.16, 0.3, 0.42), vec3(0.34, 0.18, 0.42), smoothstep(0.35, 0.65, hue));
  gasCol = mix(gasCol, vec3(0.42, 0.24, 0.16), smoothstep(0.6, 0.8, fbm3(uv * 0.5 - 4.0, 0.45)));
  vec3 col = gasCol * gas * 0.05;

  vec3 s = starLayer(p - 37.0, 6.0, 0.55, px) * 0.6;
  s += starLayer(p + 71.0, 12.0, 0.55, px) * 0.75;
  s += starLayer(p - 5.0, 28.0, 0.5, px) * 1.2;
  // Background stars sit at half strength so the galaxy disk stays the brightest thing on screen.
  col += s * (0.8 + gas * 0.8) * 0.5;
  col += farGalaxy(p, 90.0, 0.18, px) + farGalaxy(p + 45.0, 160.0, 0.1, px) * 0.7;

  gl_FragColor = vec4(col * uExposure, 1.0);
}
`;

export const NEBULA_VERT = /* glsl */ `
varying vec2 vWorld;

void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vWorld = w.xz;
  gl_Position = projectionMatrix * viewMatrix * w;
}
`;

// Parallax gas sheet below the galaxy: soft warped clouds in teal, violet and rust with thin bright filaments.
export const NEBULA_FRAG = /* glsl */ `
uniform vec2 uCenter;
uniform float uRadius;
uniform float uScale;
uniform vec2 uSeed;
uniform float uIntensity;

varying vec2 vWorld;

${SPACE_NOISE_GLSL}

void main() {
  float px = length(fwidth(vWorld)) * 0.7;
  vec2 q = vWorld - uCenter;
  float r = length(q) / uRadius;
  vec2 p = q / uScale + uSeed;
  float pxs = px / uScale;

  // Broad warp only needs three octaves; the body and filaments keep the pixel-aware detail.
  vec2 warp = vec2(fbm3(p, 0.045), fbm3(p + 17.0, 0.045)) - 0.5;
  vec2 pw = p + warp * 38.0;
  float body = smoothstep(0.42, 0.82, fbm(pw, 0.03, pxs));
  float fil = smoothstep(0.55, 0.95, ridged(pw * 1.3 + 9.0, 0.05, pxs));
  float hole = smoothstep(0.45, 0.75, fbm3(p + 41.0, 0.02));

  float hue = fbm3(p * 0.7 + 5.0, 0.012);
  vec3 c = mix(vec3(0.08, 0.42, 0.72), vec3(0.52, 0.14, 0.62), smoothstep(0.35, 0.62, hue));
  c = mix(c, vec3(0.85, 0.32, 0.1), smoothstep(0.6, 0.8, fbm3(p * 0.6 - 13.0, 0.015)));

  float density = body * (0.55 + 0.9 * fil) * (1.0 - hole * 0.75);
  float env = smoothstep(1.35, 0.45, r);
  gl_FragColor = vec4(c * density * env * uIntensity, 1.0);
}
`;
