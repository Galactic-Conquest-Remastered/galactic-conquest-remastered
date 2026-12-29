// Swaps a planet's surface between its base bake and sharper bakes, drawing each a little per frame and crossfading it in.
import type { WebGLRenderer } from "three";
import { BakePacer } from "./BakePacer";
import { PlanetBaker, type BakeTerrain, type PlanetBake } from "./PlanetBaker";
import type { PlanetRecipe } from "./PlanetRecipe";
import type { PlanetMaterials } from "./planetShaders";

// Crossfade from the bake on screen to the finished new one.
const FADE_MS = 350;

/** One planet's surface bakes: what is on screen now, and the sharper or softer bake fading in over it. */
export class SharpBlend {
  // Bake fully on screen; the base bake, or a sharp bake this blend holds.
  private shown: PlanetBake;
  private shownScale: number | undefined = undefined;
  // Bake being drawn, then faded in over `shown`.
  private incoming: PlanetBake | null = null;
  private incomingScale: number | undefined = undefined;
  // When `incoming` finished drawing; null while it is still drawing.
  private fadeStart: number | null = null;

  constructor(
    private readonly gl: WebGLRenderer,
    private readonly recipe: PlanetRecipe,
    private readonly seed: number,
    private readonly terrain: BakeTerrain,
    private readonly base: PlanetBake,
  ) {
    this.shown = base;
  }

  /** Sets the sharp scale to show; undefined goes back to the base bake at once, since the planet is small on screen then. */
  want(scale: number | undefined): void {
    const target = this.incoming ? this.incomingScale : this.shownScale;
    if (scale === target) return;
    this.dropIncoming();
    if (scale === undefined) {
      this.dropShown();
      return;
    }
    if (scale === this.shownScale) return;
    this.incoming = PlanetBaker.instance.acquireGradual(this.gl, this.recipe, this.seed, scale, this.terrain);
    this.incomingScale = scale;
    this.fadeStart = null;
  }

  /**
   * Draws more of the incoming bake or steps its fade, and points the surface material at the result; call once a
   * frame. While `paused` nothing more is drawn, so a moving camera does not pay for the bake.
   */
  frame(materials: PlanetMaterials, paused: boolean): void {
    if (this.incoming) {
      if (this.fadeStart === null) {
        if (!paused) PlanetBaker.instance.advance(this.incoming, BakePacer.instance.take());
        if (!PlanetBaker.instance.isComplete(this.incoming)) {
          showBakes(materials, this.shown, this.shown, 0);
          return;
        }
        this.fadeStart = performance.now();
      }
      const t = Math.min((performance.now() - this.fadeStart) / FADE_MS, 1);
      if (t < 1) {
        showBakes(materials, this.shown, this.incoming, t * t * (3 - 2 * t));
        return;
      }
      this.dropShown();
      this.shown = this.incoming;
      this.shownScale = this.incomingScale;
      this.incoming = null;
      this.incomingScale = undefined;
    }
    showBakes(materials, this.shown, this.shown, 0);
  }

  /** Releases the sharp bakes and goes back to the base bake; the blend stays usable. */
  dispose(): void {
    this.dropIncoming();
    this.dropShown();
  }

  // Releases the bake being drawn or faded in.
  private dropIncoming(): void {
    if (this.incoming) PlanetBaker.instance.release(this.incoming);
    this.incoming = null;
    this.incomingScale = undefined;
    this.fadeStart = null;
  }

  // Releases a sharp bake on screen and shows the base bake again; the base bake belongs to the caller.
  private dropShown(): void {
    if (this.shown !== this.base) PlanetBaker.instance.release(this.shown);
    this.shown = this.base;
    this.shownScale = undefined;
  }
}

// Points the surface at a bake and the bake fading in over it, mixed by `mix` (0 reads only the first).
function showBakes(materials: PlanetMaterials, from: PlanetBake, to: PlanetBake, mix: number): void {
  const u = materials.surface.uniforms;
  u.uAlbedo!.value = from.albedo;
  u.uRelief!.value = from.relief;
  u.uClouds!.value = from.clouds;
  u.uAlbedoSharp!.value = to.albedo;
  u.uReliefSharp!.value = to.relief;
  u.uCloudsSharp!.value = to.clouds;
  u.uSharpMix!.value = mix;
  // Angular size of a cloud texel, eased from the old bake's to the new one's over the fade.
  u.uCloudTexel!.value = (Math.PI / 2) / (from.cloudTexels + (to.cloudTexels - from.cloudTexels) * mix);
}
