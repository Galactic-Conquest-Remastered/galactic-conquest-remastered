// Impact-crater height field for bake GLSL (needs worley from the bake noise library).
export const CRATERS_GLSL = /* glsl */ `
// Impact craters at one scale: bowl, raised rim, only a share of cells hold one.
float craterField(vec3 p, float freq, float share, float depth) {
  vec2 w = worley(p * freq);
  float on = step(1.0 - share, fract(w.y * 7.31));
  float radius = mix(0.16, 0.4, fract(w.y * 13.7));
  float d = w.x / radius;
  float bowl = -depth * (1.0 - smoothstep(0.0, 1.0, d));
  float rim = depth * 0.4 * exp(-pow((d - 1.05) / 0.2, 2.0));
  return on * (bowl + rim);
}
`;
