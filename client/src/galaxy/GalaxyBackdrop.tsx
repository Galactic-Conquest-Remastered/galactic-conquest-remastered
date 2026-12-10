// Procedural spiral galaxy under the planet network, with faint region names.
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useFrame } from "@react-three/fiber";
import {
  CustomBlending,
  OneFactor,
  OneMinusSrcAlphaFactor,
  CanvasTexture,
  LinearMipmapLinearFilter,
  MeshBasicMaterial,
  PlaneGeometry,
  ShaderMaterial,
  SRGBColorSpace,
  Vector2,
  type Group,
} from "three";
import { galaxyStyle, type GalaxyStyle } from "../app/galaxyStyle";
import { GALAXY_FRAG, GALAXY_VERT } from "./shaders/galaxy";
import { MAP_SPREAD } from "./model/presentation.js";
import { noRaycast, sharedUniforms } from "./sceneShared";
import { BACKDROP_ORDER } from "./DeepSpace";

export const GALAXY_SIZE = 90 * MAP_SPREAD;
export const GALAXY_RADIUS = GALAXY_SIZE / 2;
// The disk's visible arms end near 0.45 of its size; planets should sit inside that.
const DISK_REACH = 0.42;

/** Galaxy radius that keeps every planet inside the visible disk, never smaller than the classic layout's. */
export function galaxyRadiusFor(planets: { x: number; z: number }[], cx: number, cz: number): number {
  let far = 0;
  for (const p of planets) far = Math.max(far, Math.hypot(p.x - cx, p.z - cz));
  return Math.max(GALAXY_RADIUS, far / (DISK_REACH * 2));
}
// Galactic center relative to the planet network center: the network sits in the core, slightly off-center.
export const GALAXY_OFFSET: [number, number] = [-1.6 * MAP_SPREAD, -7.6 * MAP_SPREAD];

const GALAXY_Y = -0.05;
const GALAXY_SPIN = (Math.PI * 2) / 14400;
const PARALLAX = 0.12;
// Galaxy style setting to shader defines: detailed draws the HD core, stars keeps the plain core and adds its star crowd.
const STYLE_DEFINES: Record<GalaxyStyle, Record<string, string>> = {
  plain: {},
  detailed: { HD_GALAXY: "" },
  stars: { CORE_STARS: "" },
};

type Region = { name: string; x: number; z: number; width: number };

// Region names in layout units relative to the galactic center; scaled by MAP_SPREAD when placed.
// Distance from the center follows the canon galaxy map's rings; the angles are spread out; Unknown Regions lie west.
const REGIONS: Region[] = [
  { name: "DEEP CORE", x: -3, z: 4.5, width: 5.5 },
  { name: "INNER RIM", x: -9, z: 10, width: 7 },
  { name: "MID RIM", x: 14, z: 15, width: 8 },
  { name: "OUTER RIM", x: 22, z: -25, width: 11 },
  { name: "UNKNOWN REGIONS", x: -28, z: -2, width: 13 },
];

// Paints an upright, tracked region name in the menu face.
function regionTexture(name: string): { texture: CanvasTexture; aspect: number } {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d")!;
  const fontPx = 160;
  const font = `500 ${fontPx}px "Roboto Condensed", sans-serif`;
  ctx.font = font;
  ctx.letterSpacing = `${Math.round(fontPx * 0.28)}px`;
  const w = Math.ceil(ctx.measureText(name).width + fontPx);
  const h = Math.ceil(fontPx * 1.5);
  canvas.width = w;
  canvas.height = h;
  ctx.font = font;
  ctx.letterSpacing = `${Math.round(fontPx * 0.28)}px`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "rgba(186, 206, 214, 0.95)";
  // Black contrast shadow keeps the inner names readable over the bright bulge.
  ctx.shadowColor = "#000";
  ctx.shadowBlur = fontPx * 0.2;
  ctx.fillText(name, w / 2, h / 2);
  ctx.fillText(name, w / 2, h / 2);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  texture.minFilter = LinearMipmapLinearFilter;
  return { texture, aspect: h / w };
}

// Flat region name decal lying on the galaxy plane.
function RegionLabel({ region, cx, cz, k }: { region: Region; cx: number; cz: number; k: number }) {
  const { geometry, material } = useMemo(() => {
    const { texture, aspect } = regionTexture(region.name);
    return {
      geometry: new PlaneGeometry(region.width * MAP_SPREAD * k, region.width * MAP_SPREAD * k * aspect).rotateX(-Math.PI / 2),
      material: new MeshBasicMaterial({
        map: texture,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        toneMapped: false,
      }),
    };
  }, [region, k]);

  useEffect(
    () => () => {
      geometry.dispose();
      material.map?.dispose();
      material.dispose();
    },
    [geometry, material],
  );

  return (
    <mesh
      geometry={geometry}
      material={material}
      position={[cx + region.x * MAP_SPREAD * k, GALAXY_Y + 0.01, cz + region.z * MAP_SPREAD * k]}
      renderOrder={BACKDROP_ORDER.galaxy}
      raycast={noRaycast}
    />
  );
}

// Galaxy plane centered on the galactic center; focus is the planet network center; radius grows with the map.
export function GalaxyBackdrop({
  cx,
  cz,
  focusX,
  focusZ,
  radius = GALAXY_RADIUS,
}: {
  cx: number;
  cz: number;
  focusX: number;
  focusZ: number;
  radius?: number;
}) {
  const size = radius * 2;
  const k = radius / GALAXY_RADIUS;
  // The plane is 1.5x the galaxy scale so the shader's rim fade reaches zero inside it; at 1x its square edge showed as a hard line.
  const geometry = useMemo(() => new PlaneGeometry(size * 1.5, size * 1.5).rotateX(-Math.PI / 2), [size]);
  const style = useSyncExternalStore(galaxyStyle.subscribe, galaxyStyle.get);
  const material = useMemo(
    () =>
      new ShaderMaterial({
        vertexShader: GALAXY_VERT,
        fragmentShader: GALAXY_FRAG,
        defines: STYLE_DEFINES[style],
        uniforms: {
          uTime: sharedUniforms.uTime,
          uSpin: { value: GALAXY_SPIN },
          uSize: { value: GALAXY_SIZE },
          uExposure: { value: 0.34 },
          uCenter: { value: new Vector2() },
        },
        // Premultiplied: dst * (1 - alpha) + color, so the disk glows and absorbs what is behind it in one pass.
        blending: CustomBlending,
        blendSrc: OneFactor,
        blendDst: OneMinusSrcAlphaFactor,
        transparent: true,
        depthWrite: false,
      }),
    [style],
  );
  const groupRef = useRef<Group>(null);

  useEffect(() => {
    material.uniforms.uCenter.value.set(cx, cz);
    material.uniforms.uSize.value = size;
  }, [material, cx, cz, size]);

  useFrame(({ camera }) => {
    const group = groupRef.current;
    if (!group) return;
    group.position.set((camera.position.x - focusX) * PARALLAX, 0, (camera.position.z - focusZ) * PARALLAX);
  });

  useEffect(() => () => geometry.dispose(), [geometry]);
  useEffect(() => () => material.dispose(), [material]);

  // Only the disk drifts with parallax; region names stay fixed to the planets they describe.
  return (
    <>
      <group ref={groupRef}>
        <mesh
          geometry={geometry}
          material={material}
          position={[cx, GALAXY_Y, cz]}
          renderOrder={BACKDROP_ORDER.galaxy}
          frustumCulled={false}
          raycast={noRaycast}
        />
      </group>
      {REGIONS.map((r) => (
        <RegionLabel key={r.name} region={r} cx={cx} cz={cz} k={k} />
      ))}
    </>
  );
}
