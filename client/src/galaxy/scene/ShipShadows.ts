// World-space hull occluders and the fitted sun shadow map, shared with the planet sun shader.
import { DepthFormat, DepthTexture, LessEqualCompare, LinearFilter, Matrix4, UnsignedIntType, Vector4, type Texture } from "three";

export const SHIP_SHADOW_MAX = 16;

/** 1x1 compare-mode depth texture bound while no shadow pass has run, so `sampler2DShadow` never sees a colour texture. */
function emptySunMap(): DepthTexture {
  const tex = new DepthTexture(1, 1, UnsignedIntType);
  tex.format = DepthFormat;
  tex.compareFunction = LessEqualCompare;
  tex.minFilter = LinearFilter;
  tex.magFilter = LinearFilter;
  // Not attached to a render target, so three only allocates it once it is marked for upload.
  tex.needsUpdate = true;
  return tex;
}

/** Filled each frame so planet surfaces can take a sun shadow from nearby hulls. */
export class ShipShadows {
  private static _instance: ShipShadows | undefined;
  readonly count = { value: 0 };
  readonly data = { value: Array.from({ length: SHIP_SHADOW_MAX }, () => new Vector4()) };
  /** Stand-in for `sunMap` with no hulls (map editor, empty map); WebGL refuses the draw if the slot is a colour texture. */
  readonly emptySunMap: Texture = emptySunMap();
  /** Sun shadow depth map of the hulls (the empty stand-in until the first shadow pass). */
  readonly sunMap: { value: Texture } = { value: this.emptySunMap };
  /** World to shadow-map UV and depth; points at the light's own matrix. */
  readonly sunMatrix: { value: Matrix4 } = { value: new Matrix4() };
  /** 1 while the shadow box holds visible hulls. */
  readonly sunOn = { value: 0 };
  /** Penumbra radius in shadow-map UV. */
  readonly sunSoft = { value: 0 };

  private constructor() {}

  /** Shared list sampled by every planet surface material. */
  static get instance(): ShipShadows {
    ShipShadows._instance ??= new ShipShadows();
    return ShipShadows._instance;
  }

  /** Drops last frame's hulls. Call before the fleet sides write. */
  clear(): void {
    this.count.value = 0;
  }

  /** One hull sphere: world center and radius. */
  add(x: number, y: number, z: number, radius: number): void {
    const i = this.count.value;
    if (i >= SHIP_SHADOW_MAX) return;
    this.data.value[i].set(x, y, z, radius);
    this.count.value = i + 1;
  }
}
