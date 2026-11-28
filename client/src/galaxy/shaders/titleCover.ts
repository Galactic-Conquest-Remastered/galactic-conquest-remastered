// Shared GLSL: how much a fragment sits under a planet title, so map lines can fade behind names.
export const TITLE_COVER_GLSL = /* glsl */ `
uniform sampler2D uTitles;
uniform float uTitleCount;
uniform vec2 uResolution;

// Soft cover of this fragment by any planet-title ellipse, in NDC.
float titleCover() {
  vec2 ndc = (gl_FragCoord.xy / uResolution) * 2.0 - 1.0;
  float cover = 0.0;
  for (int i = 0; i < 64; i++) {
    if (float(i) >= uTitleCount) break;
    vec4 t = texture2D(uTitles, vec2((float(i) + 0.5) / 64.0, 0.5));
    vec2 d = (ndc - t.xy) / t.zw;
    cover = max(cover, exp(-dot(d, d) * 1.35));
  }
  return cover;
}
`;
