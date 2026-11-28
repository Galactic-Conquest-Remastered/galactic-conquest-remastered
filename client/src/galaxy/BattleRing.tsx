// Battle marker: a thin glowing ring at the idle ring's width that replaces the planet's idle ring.
import { useEffect, useMemo } from "react";
import { AdditiveBlending, Color, DoubleSide, MeshBasicMaterial, RingGeometry } from "three";
import { RING_RENDER_ORDER, noRaycast, titleUniforms } from "./sceneShared";
import { withMinRingWidth } from "./shaders/ringMinWidth";
import { TITLE_COVER_GLSL } from "./shaders/titleCover";

// Same width as the idle owner ring it replaces, so the battle ring reads as that ring lit up.
const RING = new RingGeometry(1, 1.022, 160).rotateX(-Math.PI / 2);
// Narrow soft halo hugging the ring; no wide dark band outside it.
const GLOW = new RingGeometry(1, 1.05, 160).rotateX(-Math.PI / 2);

/** Fades the ring (and so its bloom) where a planet title sits, the same way hyperlanes soften, so names read on top of it. */
function fadeUnderTitles(material: MeshBasicMaterial, outer: number): MeshBasicMaterial {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTitles = titleUniforms.uTitles;
    shader.uniforms.uTitleCount = titleUniforms.uTitleCount;
    shader.uniforms.uResolution = titleUniforms.uResolution;
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", `#include <common>\n${TITLE_COVER_GLSL}`)
      .replace("#include <opaque_fragment>", "diffuseColor.a *= 1.0 - titleCover() * 0.92;\n#include <opaque_fragment>");
  };
  material.customProgramCacheKey = () => "battle-ring-title-fade";
  return withMinRingWidth(material, 1, outer);
}

type BattleRingProps = {
  /** Ring radius in world units (the planet's idle ring radius). */
  radius: number;
  /** Ring color as a hex string. */
  color: string;
  /** Height above the map plane. */
  y: number;
};

// Glowing ring that marks a planet with a live battle.
export function BattleRing({ radius, color, y }: BattleRingProps) {
  const ringMat = useMemo(
    () =>
      fadeUnderTitles(new MeshBasicMaterial({
        color: new Color(color).multiplyScalar(1.5),
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
        side: DoubleSide,
        toneMapped: false,
      }), 1.022),
    [color],
  );
  const glowMat = useMemo(
    () =>
      fadeUnderTitles(new MeshBasicMaterial({
        color: new Color(color),
        transparent: true,
        opacity: 0.18,
        depthWrite: false,
        blending: AdditiveBlending,
        side: DoubleSide,
        toneMapped: false,
      }), 1.05),
    [color],
  );

  useEffect(
    () => () => {
      ringMat.dispose();
      glowMat.dispose();
    },
    [ringMat, glowMat],
  );

  return (
    <group position-y={y}>
      <mesh geometry={GLOW} material={glowMat} scale={radius} renderOrder={RING_RENDER_ORDER} raycast={noRaycast} />
      <mesh geometry={RING} material={ringMat} scale={radius} renderOrder={RING_RENDER_ORDER + 1} raycast={noRaycast} />
    </group>
  );
}
