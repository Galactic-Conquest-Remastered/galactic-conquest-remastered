// Line networks for bake GLSL (needs the bake noise library): long curving arcs and branching channel systems.
export const CHANNELS_GLSL = /* glsl */ `
// Distance (p units, along the surface) to the zero line of one low-frequency noise field: long, gently curving arcs.
float lineaDist(vec3 p, vec3 s, float f, vec3 off) {
  vec4 n = noised(p * f + off);
  vec3 g = n.yzw - s * dot(n.yzw, s);
  return abs(n.x) / max(f * length(g), 1e-4);
}

// Branching channel network 0..1 (trunks, tributaries near trunks, twigs near tributaries), antialiased.
float branches(vec3 p, vec3 q, float f, float w) {
  float a = abs(gnoise(p * f + q * 2.0 + 7.0));
  float b = abs(gnoise(p * f * 2.3 + q * 3.0 + 19.0));
  float c = abs(gnoise(p * f * 5.0 + q * 4.0 + 37.0));
  float trunk = bakeLine(a, w * 2.0);
  float trib = bakeLine(b, w * 1.4) * smoothstep(0.35, 0.1, a);
  float twig = bakeLine(c, w) * smoothstep(0.3, 0.08, b) * smoothstep(0.5, 0.2, a);
  return max(trunk, max(trib * 0.9, twig * 0.7));
}
`;
