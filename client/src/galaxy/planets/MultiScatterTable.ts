// Multiple-scattering table for a recipe's atmosphere (Hillaire 2020): light scattered more than once, by height and sun angle.
import {
  HalfFloatType,
  LinearFilter,
  Mesh,
  OrthographicCamera,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  WebGLRenderTarget,
  type Texture,
  type WebGLRenderer,
} from "three";
import { ATMOSPHERE_GLSL } from "./glsl/atmosphere";
import { PlanetBaker } from "./PlanetBaker";
import type { PlanetRecipe } from "./PlanetRecipe";

/** Table size (MS_TABLE_SIZE in atmosphere.ts): x is the sun's cosine to the local up (-1..1), y the height from ground to atmosphere top. */
export const MULTI_SCATTER_SIZE = 32;
const SIZE = MULTI_SCATTER_SIZE;
// Directions sampled around each table point, and march steps along each.
const DIRECTIONS = 64;
const STEPS = 20;
// Light the ground bounces back up into the atmosphere.
const GROUND_ALBEDO = 0.3;

const VERT = /* glsl */ `
void main() {
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const FRAG = /* glsl */ `
${ATMOSPHERE_GLSL}
const int DIRECTIONS = ${DIRECTIONS};
const int STEPS = ${STEPS};
const float GROUND_ALBEDO = ${GROUND_ALBEDO.toFixed(2)};

// Second-order light and the share re-scattered per bounce at one point, summed as a geometric series.
void main() {
  vec2 uv = gl_FragCoord.xy / ${SIZE.toFixed(1)};
  float mu = uv.x * 2.0 - 1.0;
  vec3 p = vec3(0.0, 1.0 + 0.0005 + uv.y * (uAtmoTop - 1.0 - 0.001), 0.0);
  vec3 l = vec3(sqrt(max(1.0 - mu * mu, 0.0)), mu, 0.0);
  vec3 second = vec3(0.0);
  vec3 transfer = vec3(0.0);
  for (int k = 0; k < DIRECTIONS; k++) {
    // Fibonacci sphere: even directions all around.
    float z = 1.0 - (float(k) + 0.5) * (2.0 / float(DIRECTIONS));
    float r = sqrt(max(1.0 - z * z, 0.0));
    float a = float(k) * 2.39996323;
    vec3 rd = vec3(r * cos(a), z, r * sin(a));
    vec2 ground = raySphere(p, rd, 1.0);
    bool hitsGround = ground.x > 0.0;
    float tEnd = hitsGround ? ground.x : raySphere(p, rd, uAtmoTop).y;
    float ds = max(tEnd, 0.0) / float(STEPS);
    vec2 od = vec2(0.0);
    for (int i = 0; i < STEPS; i++) {
      vec3 q = p + rd * (ds * (float(i) + 0.5));
      vec2 d = atmoDensity(q) * ds;
      vec3 scatter = uBetaR * d.x + vec3(uBetaM * d.y);
      vec3 seen = extinction(od + d * 0.5);
      second += seen * scatter * extinction(sunDepth(q, l)) * planetShadow(q, l);
      transfer += seen * scatter;
      od += d;
    }
    if (hitsGround) {
      vec3 g = p + rd * ground.x;
      float ndl = max(dot(normalize(g), l), 0.0);
      second += extinction(od) * extinction(sunDepth(g, l)) * ndl * (GROUND_ALBEDO / PI);
    }
  }
  // Uniform phase over the sphere: the 4 pi of the solid angle and the 1 / 4 pi of the phase cancel.
  second /= float(DIRECTIONS);
  transfer /= float(DIRECTIONS);
  gl_FragColor = vec4(second / max(vec3(1.0) - transfer, vec3(1e-3)), 1.0);
}
`;

/** Computes and caches each recipe's table per renderer and WebGL context generation. */
export class MultiScatterTable {
  private static _instance: MultiScatterTable | undefined;
  private readonly tables = new WeakMap<WebGLRenderer, { generation: number; byRecipe: Map<string, WebGLRenderTarget> }>();
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad = new Mesh(new PlaneGeometry(2, 2));

  private constructor() {
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  /** Shared tables. */
  static get instance(): MultiScatterTable {
    MultiScatterTable._instance ??= new MultiScatterTable();
    return MultiScatterTable._instance;
  }

  /** The recipe's table, computed on first use on this renderer and again after a context restore. */
  texture(gl: WebGLRenderer, recipe: PlanetRecipe, atmosphere: Record<string, { value: unknown }>): Texture {
    // A restored context lost every table; start over for the new generation.
    const generation = PlanetBaker.instance.generation(gl);
    let tables = this.tables.get(gl);
    if (!tables || tables.generation !== generation) {
      tables = { generation, byRecipe: new Map() };
      this.tables.set(gl, tables);
    }
    const cached = tables.byRecipe.get(recipe.id);
    if (cached) return cached.texture;
    const target = new WebGLRenderTarget(SIZE, SIZE, {
      format: RGBAFormat,
      type: HalfFloatType,
      minFilter: LinearFilter,
      magFilter: LinearFilter,
      depthBuffer: false,
      generateMipmaps: false,
    });
    const material = new ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms: atmosphere, depthTest: false, depthWrite: false });
    this.quad.material = material;
    const prevTarget = gl.getRenderTarget();
    const prevFace = gl.getActiveCubeFace();
    const prevMip = gl.getActiveMipmapLevel();
    gl.setRenderTarget(target);
    gl.render(this.scene, this.camera);
    gl.setRenderTarget(prevTarget, prevFace, prevMip);
    material.dispose();
    tables.byRecipe.set(recipe.id, target);
    return target.texture;
  }
}
