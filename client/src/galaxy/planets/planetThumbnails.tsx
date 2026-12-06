// Renders and caches genuine 3D shader thumbnails for each of the 9 planet looks.
import { useSyncExternalStore } from "react";
import {
  Group,
  Mesh,
  PerspectiveCamera,
  RGBAFormat,
  Scene,
  SphereGeometry,
  UnsignedByteType,
  WebGLRenderTarget,
  type WebGLRenderer,
} from "three";
import type { PlanetLook } from "../model/types.js";
import { PlanetBaker } from "./PlanetBaker";
import { createPlanetMaterials } from "./planetShaders";
import { recipeForLook } from "./recipes";

const ALL_LOOKS: readonly PlanetLook[] = [
  "ocean",
  "desert",
  "ice",
  "forest",
  "jungle",
  "lava",
  "city",
  "gas",
  "rock",
];

const SIZE = 96;
const SEED = 0.42;
const cache = new Map<PlanetLook, string>();
const listeners = new Set<() => void>();
let snapshotVersion = 0;
let started = false;

function emit(): void {
  snapshotVersion += 1;
  for (const fn of listeners) fn();
}

// Renders one baked planet look into a 96x96 PNG data URL using the live WebGLRenderer.
function renderOneThumbnail(gl: WebGLRenderer, look: PlanetLook, target: WebGLRenderTarget): string | null {
  if ( typeof document === "undefined") return null;
  const recipe = recipeForLook(look);
  const seed = recipe.defaultSeed ?? SEED;
  const bake = PlanetBaker.instance.acquire(gl, recipe, seed, 0.25);
  const materials = createPlanetMaterials(gl, recipe, bake);
  const surfGeo = new SphereGeometry(1, 64, 48);
  const haloGeo = new SphereGeometry(recipe.atmosphere.top, 48, 32);

  const scene = new Scene();
  const group = new Group();
  group.rotation.set(-recipe.axisTilt, 0, -0.05);
  const surfMesh = new Mesh(surfGeo, materials.surface);
  surfMesh.rotation.y = seed * Math.PI * 2;
  const haloMesh = new Mesh(haloGeo, materials.halo);
  group.add(surfMesh);
  group.add(haloMesh);
  scene.add(group);

  const camera = new PerspectiveCamera(31, 1, 0.1, 20);
  camera.position.set(-1.35, 2.1, 2.9);
  camera.lookAt(0, 0, 0);

  const prevTarget = gl.getRenderTarget();
  const prevFace = gl.getActiveCubeFace();
  const prevMip = gl.getActiveMipmapLevel();
  const prevAutoClear = gl.autoClear;
  gl.autoClear = true;
  gl.setRenderTarget(target);
  gl.clear(true, true, false);
  gl.render(scene, camera);

  const pixels = new Uint8Array(SIZE * SIZE * 4);
  gl.readRenderTargetPixels(target, 0, 0, SIZE, SIZE, pixels);
  gl.setRenderTarget(prevTarget, prevFace, prevMip);
  gl.autoClear = prevAutoClear;

  surfGeo.dispose();
  haloGeo.dispose();
  materials.surface.dispose();
  materials.halo.dispose();
  PlanetBaker.instance.release(bake);

  const canvas = document.createElement("canvas");
  canvas.width = SIZE;
  canvas.height = SIZE;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const img = ctx.createImageData(SIZE, SIZE);
  for (let y = 0; y < SIZE; y++) {
    const srcRow = (SIZE - 1 - y) * SIZE * 4;
    const dstRow = y * SIZE * 4;
    for (let x = 0; x < SIZE * 4; x++) {
      img.data[dstRow + x] = pixels[srcRow + x];
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL("image/png");
}

// Kicks off background 3D thumbnail generation for all 9 planet looks once a WebGLRenderer is ready.
export function ensurePlanetThumbnails(gl: WebGLRenderer): void {
  if (started || cache.size === ALL_LOOKS.length) return;
  started = true;
  void (async () => {
    const target = new WebGLRenderTarget(SIZE, SIZE, {
      format: RGBAFormat,
      type: UnsignedByteType,
      depthBuffer: true,
    });
    try {
      for (const look of ALL_LOOKS) {
        if (cache.has(look)) continue;
        const recipe = recipeForLook(look);
        await PlanetBaker.instance.prepare(gl, recipe);
        const url = renderOneThumbnail(gl, look, target);
        if (url) {
          cache.set(look, url);
          emit();
        }
      }
    } finally {
      target.dispose();
    }
  })();
}

// Subscribes a menu icon to the rendered 3D planet thumbnail cache.
export function PlanetIcon({ look, className = "me-orb" }: { look: PlanetLook; className?: string }) {
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => snapshotVersion,
  );
  const src = cache.get(look);
  if (src) {
    return <img src={src} alt="" className={`${className} is-3d`} draggable={false} />;
  }
  return <span className={`${className} me-orb--${look}`} />;
}
