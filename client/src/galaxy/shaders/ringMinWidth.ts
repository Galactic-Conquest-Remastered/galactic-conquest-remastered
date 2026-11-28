// Keeps flat map rings at least a couple of pixels thick so they stay solid lines when zoomed out, the way hyperlanes do.
import type { MeshBasicMaterial } from "three";
import { Vector2 } from "three";
import { titleUniforms } from "../sceneShared";

/** Half-thickness floor in device pixels; thinner rings are sampled in patches and read as a dotted line. */
const MIN_HALF_PX = 1.25;
/** Widening cap, so a ring far out never turns into a band. */
const MAX_WIDEN = 12;

/**
 * Widens a ring mesh's band to a minimum screen thickness and dims it by the widening (the same light over more pixels).
 * `inner` and `outer` are the ring geometry's radii. Chains onto any shader patch already on the material.
 */
export function withMinRingWidth<T extends MeshBasicMaterial>(material: T, inner = 1, outer = 1.022): T {
  const previous = material.onBeforeCompile;
  const baseKey = material.customProgramCacheKey();
  material.onBeforeCompile = (shader, renderer) => {
    previous.call(material, shader, renderer);
    shader.uniforms.uRingRes = titleUniforms.uResolution;
    shader.uniforms.uRingBand = { value: new Vector2((inner + outer) / 2, (outer - inner) / 2) };
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
uniform vec2 uRingRes;
uniform vec2 uRingBand;
varying float vRingDim;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
{
  float ringLen = length(position.xz);
  vec2 ringDir = ringLen > 1e-5 ? position.xz / ringLen : vec2(1.0, 0.0);
  vec4 ringClip = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  float ringScale = length(modelMatrix[0].xyz);
  float halfPx = uRingBand.y * ringScale * uRingRes.y * 0.5 * projectionMatrix[1][1] / max(ringClip.w, 1e-4);
  // Resolution is (1, 1) until the first frame uploads it; do not widen on that frame.
  float widen = uRingRes.x > 2.0 ? clamp(${MIN_HALF_PX.toFixed(2)} / max(halfPx, 1e-4), 1.0, ${MAX_WIDEN.toFixed(1)}) : 1.0;
  vRingDim = pow(widen, -0.7);
  transformed.xz = ringDir * (uRingBand.x + (ringLen - uRingBand.x) * widen);
}`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vRingDim;")
      .replace("#include <opaque_fragment>", "diffuseColor.a *= vRingDim;\n#include <opaque_fragment>");
  };
  material.customProgramCacheKey = () => `${baseKey}|ring-min-width`;
  material.needsUpdate = true;
  return material;
}
