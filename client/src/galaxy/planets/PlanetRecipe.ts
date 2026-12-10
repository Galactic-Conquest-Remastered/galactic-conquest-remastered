// Contract for one baked planet type: bake GLSL plus the runtime look parameters.

export type PlanetRecipe = {
  id: string;
  /**
   * GLSL that defines, for a unit direction s:
   * `Terrain planetTerrain(vec3 s)` (height with sea level 0 and land above, gully depth and ridge height 0..1),
   * `vec4 planetSurface(vec3 s, Terrain terrain)` (linear albedo, water mask),
   * `float planetLights(vec3 s, Terrain terrain)` (night lights 0..1),
   * `float planetClouds(vec3 s)` (cloud cover 0..1).
   * `uSeedOff`, `uErosionColor` (how much gullies and ridges may tint color, 0..1), `PI`, the bake noise library, `erosionFilter` and `erosionMaxFreq()` are in scope.
   */
  bakeGlsl: string;
  /**
   * GPU cost of baking one texel, relative to an ordinary recipe (default 1). The bake draws a costly recipe in
   * smaller steps per frame, so set it from a measured bake when a recipe's shader is heavy.
   */
  bakeCost?: number;
  /** Normal-map strength of the baked height. */
  reliefScale: number;
  atmosphere: {
    /** Outer radius in planet radii. */
    top: number;
    rayleighHeight: number;
    mieHeight: number;
    /** Zenith optical depth per RGB channel. */
    rayleighDepth: [number, number, number];
    mieDepth: number;
    mieG: number;
  };
  /**
   * `opacity` is the alpha of the densest cloud (default 0.72). `selfShadow` darkens low cloud between the
   * tops and, with High fidelity planets on, cloud that taller cloud shades from the sun (default 0). `bumpStep`
   * is the sample spacing of the cloud relief in radians (default 0.0035; never shorter than a texel of the bake
   * on screen), and `solidity` is how fast cover turns opaque (default 1).
   */
  clouds: {
    spin: number;
    height: number;
    shadow: number;
    bump: number;
    opacity?: number;
    selfShadow?: number;
    bumpStep?: number;
    solidity?: number;
  };
  ocean: { roughness: number };
  /** Baked emission; `day` is the share still visible in full sun (0 for city lights, near 1 for lava). */
  lights: { hex: string; power: number; day?: number };
  sunPower: number;
  exposure: number;
  /** Pole tilt away from the map camera so the equator faces the viewer, radians. */
  axisTilt: number;
  /** Optional default noise seed (0..1) when a planet does not specify one. */
  defaultSeed?: number;
};
