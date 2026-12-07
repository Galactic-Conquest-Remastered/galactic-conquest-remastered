// Bakes planet recipes into GPU cubemaps once per (recipe, seed) and shares them by refcount.
import {
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  RedFormat,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  UnsignedByteType,
  Vector3,
  WebGLCubeRenderTarget,
  WebGLRenderTarget,
  type CubeTexture,
  type PixelFormat,
  type WebGLRenderer,
} from "three";
import { BAKE_NOISE_GLSL } from "./glsl/bakeNoise";
import { EROSION_GLSL } from "./glsl/erosion";
import type { PlanetRecipe } from "./PlanetRecipe";

/** Cubemaps for one planet. */
export type PlanetBake = {
  key: string;
  /** sqrt-encoded albedo in RGB, water mask in A. */
  albedo: CubeTexture;
  /** Object-space normal in RGB, night lights in A. */
  relief: CubeTexture;
  /** Cloud cover in R. */
  clouds: CubeTexture;
};

/** One cube target still to fill, with the bake pass that fills it. */
type PassTarget = { pass: Pass; target: WebGLCubeRenderTarget };

/** Per-planet terrain overrides that change the bake: relief (recipe default when unset) and erosion color (0 when unset). */
/** octaveBoost: extra fbm octaves for offline renders (card art); the live map leaves it at 0. */
export type BakeTerrain = { relief?: number; erosionColor?: number; octaveBoost?: number };

type Entry = {
  bake: PlanetBake;
  targets: WebGLCubeRenderTarget[];
  refs: number;
  disposeTimer: number | null;
  gl: WebGLRenderer;
  recipe: PlanetRecipe;
  seedOff: Vector3;
  reliefScale: number;
  erosionColor: number;
  octaveBoost: number;
  passes: PassTarget[];
  /** Cube faces drawn so far, across all passes; the bake is complete at FACE_COUNT. */
  drawn: number;
};
/** Per-renderer id and context generation; the generation bumps each time the WebGL context is restored. */
type RendererState = { id: number; generation: number };
type Pass = "albedo" | "relief" | "clouds";

const ALBEDO_SIZE = 1024;
// Relief is baked smaller than albedo at the map's reduced scales; at full scale and up (close-up and lab)
// it matches albedo, since its normals carry most of the surface detail the camera sees up close.
const RELIEF_SIZE = 768;
const CLOUD_SIZE = 1024;
const DISPOSE_DELAY_MS = 2000;
const PASS_INDEX: Record<Pass, number> = { albedo: 0, relief: 1, clouds: 2 };
const FACE_COUNT = Object.keys(PASS_INDEX).length * 6;

const BAKE_VERT = /* glsl */ `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const BAKE_HEADER = /* glsl */ `
uniform int uFace;
uniform float uSize;
uniform vec3 uSeedOff;
uniform float uReliefScale;
// How much erosion gullies and ridges tint land color, 0..1 (map editor "Erosion color").
uniform float uErosionColor;
uniform float uTerrainTexels;
const float PI = 3.14159265359;
${BAKE_NOISE_GLSL}
${EROSION_GLSL}

/** A recipe's terrain at one direction: height (sea level 0, land above), gully depth and ridge height 0..1. */
struct Terrain {
  float h;
  float gully;
  float ridge;
};

// Finest erosion stripes (per radian) this bake can hold: one stripe spans at least three albedo texels.
// Every pass of one bake uses the albedo size, so color and normals see the same terrain.
float erosionMaxFreq() {
  return uTerrainTexels * 0.21;
}

// Unit direction for this texel of the current cube face (GL cube map convention). Texels are spread
// equal-angle (tan warp), so a face's center is as sharp as its corners; planetShaders.ts reads with eacDir.
vec3 faceDir() {
  vec2 c = tan((gl_FragCoord.xy / uSize * 2.0 - 1.0) * (PI * 0.25));
  if (uFace == 0) return normalize(vec3(1.0, -c.y, -c.x));
  if (uFace == 1) return normalize(vec3(-1.0, -c.y, c.x));
  if (uFace == 2) return normalize(vec3(c.x, 1.0, c.y));
  if (uFace == 3) return normalize(vec3(c.x, -1.0, -c.y));
  if (uFace == 4) return normalize(vec3(c.x, -c.y, 1.0));
  return normalize(vec3(-c.x, -c.y, -1.0));
}

// Tangent frame around a unit direction.
void tangentFrame(vec3 s, out vec3 t1, out vec3 t2) {
  vec3 up = abs(s.y) < 0.99 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  t1 = normalize(cross(up, s));
  t2 = cross(s, t1);
}
`;

const BAKE_MAIN = /* glsl */ `
// How much a full-depth gully darkens land albedo at full erosion color.
const float CREVICE_SHADE = 0.2;

void main() {
  vec3 s = faceDir();
#if BAKE_PASS == 0
  Terrain t = planetTerrain(s);
  vec4 a = planetSurface(s, t);
  // Crevice shading: gully floors on land sit in their own shadow and catch less sky.
  a.rgb *= 1.0 - CREVICE_SHADE * uErosionColor * t.gully * (1.0 - a.a);
  gl_FragColor = vec4(sqrt(max(a.rgb, 0.0)), a.a);
#elif BAKE_PASS == 1
  vec3 t1;
  vec3 t2;
  tangentFrame(s, t1, t2);
  float e = 3.0 / uSize;
  // One planetTerrain call site in a real loop; three inlined copies compile far slower on D3D.
  vec3 taps[3] = vec3[3](s, normalize(s + t1 * e), normalize(s + t2 * e));
  float h[3];
  Terrain t0;
  for (int i = 0; i < 3 + uLoopZero; i++) {
    Terrain t = planetTerrain(taps[i]);
    h[i] = t.h;
    if (i == 0) t0 = t;
  }
  float h0 = max(h[0], 0.0);
  float h1 = max(h[1], 0.0);
  float h2 = max(h[2], 0.0);
  vec3 n = normalize(s - uReliefScale * ((h1 - h0) * t1 + (h2 - h0) * t2) / e);
  gl_FragColor = vec4(n * 0.5 + 0.5, planetLights(s, t0));
#else
  gl_FragColor = vec4(planetClouds(s), 0.0, 0.0, 1.0);
#endif
}
`;

/** Owns every baked planet texture set. */
export class PlanetBaker {
  private static _instance: PlanetBaker | undefined;
  private readonly cache = new Map<string, Entry>();
  private readonly materials = new Map<string, ShaderMaterial>();
  private readonly compiles = new WeakMap<WebGLRenderer, Map<string, Promise<void>>>();
  private readonly renderers = new WeakMap<WebGLRenderer, RendererState>();
  private readonly listeners = new Set<() => void>();
  private nextRendererId = 1;
  private compileTarget: WebGLRenderTarget | undefined;
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad = new Mesh(new PlaneGeometry(2, 2));

  private constructor() {
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  /** Shared baker. */
  static get instance(): PlanetBaker {
    PlanetBaker._instance ??= new PlanetBaker();
    return PlanetBaker._instance;
  }

  /** Subscribes to context restores; bakes made before a restore are blank and must be acquired again. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Context generation of a renderer; it changes when the WebGL context is lost and restored. */
  generation(gl: WebGLRenderer): number {
    return this.rendererState(gl).generation;
  }

  // Tracks a renderer and, on its first use, drops its bakes and compiles whenever its context is restored.
  private rendererState(gl: WebGLRenderer): RendererState {
    let state = this.renderers.get(gl);
    if (state) return state;
    const created: RendererState = { id: this.nextRendererId++, generation: 0 };
    this.renderers.set(gl, created);
    gl.domElement.addEventListener("webglcontextrestored", () => this.onContextRestored(gl, created));
    return created;
  }

  // A lost context takes every cubemap with it; forget them so the next acquire re-bakes on the new context.
  private onContextRestored(gl: WebGLRenderer, state: RendererState): void {
    state.generation += 1;
    this.compiles.delete(gl);
    this.compileTarget = undefined;
    for (const [key, entry] of this.cache) {
      if (entry.gl !== gl) continue;
      if (entry.disposeTimer !== null) window.clearTimeout(entry.disposeTimer);
      this.cache.delete(key);
    }
    for (const listener of this.listeners) listener();
  }

  /** Compiles a recipe's bake programs off the main thread; acquire() after this resolves never blocks on a compile. */
  prepare(gl: WebGLRenderer, recipe: PlanetRecipe): Promise<void> {
    this.rendererState(gl);
    let compiles = this.compiles.get(gl);
    if (!compiles) {
      compiles = new Map();
      this.compiles.set(gl, compiles);
    }
    let pending = compiles.get(recipe.id);
    if (!pending) {
      const scene = new Scene();
      for (const pass of Object.keys(PASS_INDEX) as Pass[]) {
        const quad = new Mesh(this.quad.geometry, this.material(recipe, pass));
        quad.frustumCulled = false;
        scene.add(quad);
      }
      // Program keys differ with and without a bound target (tone mapping, output space); compile as the bake will draw.
      this.compileTarget ??= new WebGLRenderTarget(1, 1, { depthBuffer: false });
      const prevTarget = gl.getRenderTarget();
      const prevFace = gl.getActiveCubeFace();
      const prevMip = gl.getActiveMipmapLevel();
      gl.setRenderTarget(this.compileTarget);
      pending = gl.compileAsync(scene, this.camera).then(() => undefined);
      gl.setRenderTarget(prevTarget, prevFace, prevMip);
      compiles.set(recipe.id, pending);
    }
    return pending;
  }

  /** Returns the bake for a recipe and seed at a texture scale (1 = full size), baking it on first use. */
  acquire(gl: WebGLRenderer, recipe: PlanetRecipe, seed: number, scale = 1, terrain: BakeTerrain = {}): PlanetBake {
    const entry = this.claim(gl, recipe, seed, scale, terrain);
    this.drawFaces(entry, FACE_COUNT);
    return entry.bake;
  }

  /** Like acquire, but draws nothing yet: advance() fills it a few faces at a time, so no single frame pays the whole bake. */
  acquireGradual(gl: WebGLRenderer, recipe: PlanetRecipe, seed: number, scale = 1, terrain: BakeTerrain = {}): PlanetBake {
    return this.claim(gl, recipe, seed, scale, terrain).bake;
  }

  /** Draws up to `faces` more cube faces of a gradual bake; true once every face is drawn. */
  advance(bake: PlanetBake, faces: number): boolean {
    const entry = this.cache.get(bake.key);
    if (!entry) return false;
    this.drawFaces(entry, faces);
    return entry.drawn === FACE_COUNT;
  }

  // Finds or creates the cache entry for a bake and takes one use of it.
  private claim(gl: WebGLRenderer, recipe: PlanetRecipe, seed: number, scale: number, terrain: BakeTerrain): Entry {
    const relief = terrain.relief ?? recipe.reliefScale;
    const erosionColor = terrain.erosionColor ?? 0;
    const octaveBoost = terrain.octaveBoost ?? 0;
    // Renderer id and context generation in the key keep a stale release from touching a re-baked entry.
    const state = this.rendererState(gl);
    const key = `${state.id}.${state.generation}:${recipe.id}:${seed.toFixed(6)}:${relief.toFixed(4)}:${erosionColor.toFixed(3)}:${scale}:${octaveBoost}`;
    let entry = this.cache.get(key);
    if (!entry) {
      entry = this.createEntry(gl, recipe, seed, scale, key, relief, erosionColor, octaveBoost);
      this.cache.set(key, entry);
    }
    if (entry.disposeTimer !== null) {
      window.clearTimeout(entry.disposeTimer);
      entry.disposeTimer = null;
    }
    entry.refs += 1;
    return entry;
  }

  /** Drops one use; frees the textures shortly after the last user leaves. */
  release(bake: PlanetBake): void {
    const entry = this.cache.get(bake.key);
    if (!entry) return;
    entry.refs -= 1;
    if (entry.refs > 0) return;
    entry.disposeTimer = window.setTimeout(() => {
      if (entry.refs > 0) return;
      for (const target of entry.targets) target.dispose();
      this.cache.delete(bake.key);
    }, DISPOSE_DELAY_MS);
  }

  // Allocates the three cubemaps for one planet; nothing is drawn until drawFaces.
  private createEntry(
    gl: WebGLRenderer,
    recipe: PlanetRecipe,
    seed: number,
    scale: number,
    key: string,
    reliefScale: number,
    erosionColor: number,
    octaveBoost: number,
  ): Entry {
    const passes: PassTarget[] = [
      { pass: "albedo", target: this.cubeTarget(gl, Math.round(ALBEDO_SIZE * scale), RGBAFormat) },
      { pass: "relief", target: this.cubeTarget(gl, Math.round((scale >= 1 ? ALBEDO_SIZE : RELIEF_SIZE) * scale), RGBAFormat) },
      { pass: "clouds", target: this.cubeTarget(gl, Math.round(CLOUD_SIZE * scale), RedFormat) },
    ];
    const [albedo, relief, clouds] = passes.map((p) => p.target) as [WebGLCubeRenderTarget, WebGLCubeRenderTarget, WebGLCubeRenderTarget];
    return {
      bake: { key, albedo: albedo.texture, relief: relief.texture, clouds: clouds.texture },
      targets: [albedo, relief, clouds],
      refs: 0,
      disposeTimer: null,
      gl,
      recipe,
      seedOff: new Vector3(seed * 13.7, seed * 7.3 + 3.1, seed * 19.1 + 1.7),
      reliefScale,
      erosionColor,
      octaveBoost,
      passes,
      drawn: 0,
    };
  }

  // New mipmapped cube target for one bake pass.
  private cubeTarget(gl: WebGLRenderer, size: number, format: PixelFormat): WebGLCubeRenderTarget {
    const target = new WebGLCubeRenderTarget(size, {
      format,
      type: UnsignedByteType,
      generateMipmaps: true,
      minFilter: LinearMipmapLinearFilter,
      magFilter: LinearFilter,
      depthBuffer: false,
    });
    target.texture.anisotropy = Math.min(8, gl.capabilities.getMaxAnisotropy());
    return target;
  }

  // Draws the entry's next cube faces in pass order; a pass builds its mipmaps on its last face.
  private drawFaces(entry: Entry, faces: number): void {
    if (entry.drawn >= FACE_COUNT) return;
    const { gl } = entry;
    const prevTarget = gl.getRenderTarget();
    const prevFace = gl.getActiveCubeFace();
    const prevMip = gl.getActiveMipmapLevel();
    for (let i = 0; i < faces && entry.drawn < FACE_COUNT; i++, entry.drawn++) {
      const { pass, target } = entry.passes[Math.floor(entry.drawn / 6)]!;
      const face = entry.drawn % 6;
      const material = this.material(entry.recipe, pass);
      material.uniforms.uSize.value = target.width;
      material.uniforms.uTerrainTexels.value = entry.passes[0]!.target.width;
      material.uniforms.uSeedOff.value.copy(entry.seedOff);
      material.uniforms.uReliefScale.value = entry.reliefScale;
      material.uniforms.uErosionColor.value = entry.erosionColor;
      material.uniforms.uOctaveBoost.value = entry.octaveBoost;
      material.uniforms.uFace.value = face;
      this.quad.material = material;
      target.texture.generateMipmaps = face === 5;
      gl.setRenderTarget(target, face);
      gl.render(this.scene, this.camera);
    }
    gl.setRenderTarget(prevTarget, prevFace, prevMip);
  }

  // Bake material for a recipe pass, compiled once.
  private material(recipe: PlanetRecipe, pass: Pass): ShaderMaterial {
    const id = `${recipe.id}:${pass}`;
    const cached = this.materials.get(id);
    if (cached) return cached;
    const material = new ShaderMaterial({
      vertexShader: BAKE_VERT,
      fragmentShader: `${BAKE_HEADER}\n${recipe.bakeGlsl}\n${BAKE_MAIN}`,
      defines: { BAKE_PASS: PASS_INDEX[pass] },
      uniforms: {
        uFace: { value: 0 },
        uSize: { value: 1 },
        uSeedOff: { value: new Vector3() },
        uReliefScale: { value: 0 },
        uErosionColor: { value: 0 },
        uTerrainTexels: { value: 1 },
        uLoopZero: { value: 0 },
        uOctaveBoost: { value: 0 },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.materials.set(id, material);
    return material;
  }
}
