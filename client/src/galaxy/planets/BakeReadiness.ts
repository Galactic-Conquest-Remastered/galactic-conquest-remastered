// Counts baked planets that cannot draw yet (bake shaders compiling or the bake not done), per renderer.
import type { WebGLRenderer } from "three";

/** Lets a scene hold its reveal until every planet on its renderer has a bake to draw. */
export class BakeReadiness {
  static readonly instance = new BakeReadiness();

  private readonly counts = new WeakMap<WebGLRenderer, number>();

  /** Marks one planet as not drawable yet on this renderer; call the returned function once it is, or on unmount. */
  hold(gl: WebGLRenderer): () => void {
    this.counts.set(gl, this.pending(gl) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.counts.set(gl, this.pending(gl) - 1);
    };
  }

  /** Planets on this renderer still waiting for their bake. */
  pending(gl: WebGLRenderer): number {
    return this.counts.get(gl) ?? 0;
  }
}
