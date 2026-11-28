// Deep-space backdrop: twinkling star sphere that sits beyond the galaxy plane.
import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { AdditiveBlending, BufferAttribute, BufferGeometry, ShaderMaterial, type Points } from "three";
import { STAR_FRAG, STAR_VERT } from "./shaders/starfield";
import { sharedUniforms } from "./sceneShared";

const STAR_COUNT = 7000;
export const STAR_RADIUS = 1500;
const STAR_TINTS: [number, number, number][] = [
  [1, 1, 1],
  [1, 1, 1],
  [0.72, 0.84, 1],
  [1, 0.86, 0.68],
];

// Square patch of world space that holds fixed stars.
export type StarArea = { cx: number; cz: number; half: number };

// Scatters stars uniformly over a sphere with varied size and tint.
function buildStars(count: number, area: StarArea | undefined, brightness: number): BufferGeometry {
  const pos = new Float32Array(count * 3);
  const size = new Float32Array(count);
  const phase = new Float32Array(count);
  const color = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const u = Math.random() * 2 - 1;
    const a = Math.random() * Math.PI * 2;
    const r = Math.sqrt(1 - u * u);
    if (area) {
      // World-anchored: a deep slab under the map plane, so near and far stars parallax at different rates.
      pos.set(
        [area.cx + (Math.random() * 2 - 1) * area.half, -2 - Math.pow(Math.random(), 1.6) * 60, area.cz + (Math.random() * 2 - 1) * area.half],
        i * 3,
      );
    } else {
      pos.set([r * Math.cos(a) * STAR_RADIUS, u * STAR_RADIUS, r * Math.sin(a) * STAR_RADIUS], i * 3);
    }
    size[i] = 1.2 + Math.pow(Math.random(), 7) * 3.5;
    phase[i] = Math.random();
    const tint = STAR_TINTS[Math.floor(Math.random() * STAR_TINTS.length)];
    const dim = (0.45 + Math.pow(Math.random(), 2) * 0.55) * brightness;
    color.set([tint[0] * dim, tint[1] * dim, tint[2] * dim], i * 3);
  }
  const geo = new BufferGeometry();
  geo.setAttribute("position", new BufferAttribute(pos, 3));
  geo.setAttribute("aSize", new BufferAttribute(size, 1));
  geo.setAttribute("aPhase", new BufferAttribute(phase, 1));
  geo.setAttribute("aColor", new BufferAttribute(color, 3));
  return geo;
}

// Star sphere that follows the camera (far sky), or fixed world stars when given an area.
export function Starfield({
  count = STAR_COUNT,
  area,
  brightness = 1,
  renderOrder = -2,
}: {
  count?: number;
  area?: StarArea;
  /** Multiplier on star color; the galaxy map keeps its background stars under the disk. */
  brightness?: number;
  renderOrder?: number;
}) {
  const gl = useThree((s) => s.gl);
  const camera = useThree((s) => s.camera);
  const pointsRef = useRef<Points>(null);
  const geometry = useMemo(() => buildStars(count, area, brightness), [count, area?.cx, area?.cz, area?.half, brightness]);
  const material = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: STAR_VERT,
        fragmentShader: STAR_FRAG,
        uniforms: { uTime: sharedUniforms.uTime, uPixelRatio: { value: 1 } },
        blending: AdditiveBlending,
        transparent: true,
        depthWrite: false,
      }),
    [],
  );

  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );

  useFrame(() => {
    material.uniforms.uPixelRatio.value = gl.getPixelRatio();
    if (!area) pointsRef.current?.position.copy(camera.position);
  });

  return <points ref={pointsRef} geometry={geometry} material={material} frustumCulled={false} renderOrder={renderOrder} />;
}
