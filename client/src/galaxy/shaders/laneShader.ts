// Hyperspace lanes: static dim core; path lanes (aAnim=1) are thick with flowing dashes a-to-b.
import { TITLE_COVER_GLSL } from "./titleCover";

export const LANE_VERT = /* glsl */ `
#define MIN_HALF_PX 3.0
attribute vec2 aLane;
attribute float aLen;
attribute vec3 aColor;
attribute float aStrength;
attribute float aAnim;
attribute vec3 aSide;

uniform vec2 uResolution;

varying float vAnim;
varying float vThin;
varying vec2 vLane;
varying float vLen;
varying vec3 vColor;
varying float vStrength;

void main() {
  vLane = aLane;
  vLen = aLen;
  vColor = aColor;
  vStrength = aStrength;
  vAnim = aAnim;
  // Keep the ribbon at least a few pixels across; thinner than that it gets sampled in patches and reads as a dotted line.
  vec3 center = position - aSide;
  vec4 c = projectionMatrix * modelViewMatrix * vec4(center, 1.0);
  vec4 e = projectionMatrix * modelViewMatrix * vec4(center + aSide, 1.0);
  float halfPx = length((e.xy / e.w - c.xy / c.w) * 0.5 * uResolution);
  // Resolution is (1, 1) until the first frame uploads it; do not widen on that frame.
  float widen = uResolution.x > 2.0 ? clamp(MIN_HALF_PX / max(halfPx, 1e-3), 1.0, 12.0) : 1.0;
  vThin = widen;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(center + aSide * widen, 1.0);
}
`;

export const LANE_FRAG = /* glsl */ `
uniform float uTime;
${TITLE_COVER_GLSL}

varying vec2 vLane;
varying float vLen;
varying vec3 vColor;
varying float vStrength;
varying float vAnim;
varying float vThin;

void main() {
  float v = vLane.y;
  float cover = titleCover();
  // Under a title the ribbon widens and fades, so the lane reads as blurred rather than cut.
  float core = exp(-v * v * mix(mix(30.0, 5.0, vAnim), 1.8, cover));
  float glow = exp(-v * v * mix(4.0, 1.1, cover)) * mix(0.18, 0.08, cover);
  // Path lanes only: flowing dashes travel from a to b.
  float seg = fract(vLane.x * 1.8 - uTime * 0.9);
  float dash = smoothstep(0.0, 0.08, seg) * smoothstep(0.62, 0.5, seg);
  float flow = mix(1.0, 0.45 + 0.55 * dash, vAnim);
  float ends = smoothstep(0.0, 0.25, vLane.x) * smoothstep(0.0, 0.25, vLen - vLane.x);
  float a = (core * 0.8 * flow + glow * (1.0 + vAnim)) * ends * vStrength;
  a *= 1.0 - cover * 0.92;
  // A widened ribbon spreads the same light over more pixels, so it dims instead of thickening.
  a /= pow(vThin, 0.8);
  gl_FragColor = vec4(vColor * (1.0 + vAnim * dash * 0.5), clamp(a, 0.0, 1.0));
}
`;
