// Draws planets' first bakes a few cube-face passes per frame across all planets, so loading a galaxy never stalls a frame.
import type { WebGLRenderer } from "three";
import { PlanetBaker, type PlanetBake } from "./PlanetBaker";

/** Cube-face passes drawn per frame per renderer; one map-scale pass costs about 1 ms of GPU time. */
const PASSES_PER_FRAME = 6;

type Job = { bake: PlanetBake; onDone: () => void };

/** First-bake queue per renderer, pumped once per frame by the planets waiting on it. */
export class BakeQueue {
  static readonly instance = new BakeQueue();

  private readonly jobs = new WeakMap<WebGLRenderer, Job[]>();
  private readonly lastFrame = new WeakMap<WebGLRenderer, number>();

  /** Queues a gradual bake; onDone runs once every face is drawn (at once for a cached bake). Returns a cancel. */
  add(gl: WebGLRenderer, bake: PlanetBake, onDone: () => void): () => void {
    if (PlanetBaker.instance.advance(bake, 0)) {
      onDone();
      return () => undefined;
    }
    const job: Job = { bake, onDone };
    const list = this.jobs.get(gl) ?? [];
    list.push(job);
    this.jobs.set(gl, list);
    return () => {
      const at = list.indexOf(job);
      if (at >= 0) list.splice(at, 1);
    };
  }

  /**
   * Draws this frame's passes; calls after the first in a frame do nothing. `frame` must be the same for every caller
   * within one frame, such as the render loop's clock time (not gl.info.render.frame: every bake draw bumps that).
   */
  pump(gl: WebGLRenderer, frame: number): void {
    if (this.lastFrame.get(gl) === frame) return;
    this.lastFrame.set(gl, frame);
    const list = this.jobs.get(gl);
    for (let budget = PASSES_PER_FRAME; budget > 0 && list && list.length > 0; budget--) {
      const job = list[0]!;
      if (PlanetBaker.instance.advance(job.bake, 1)) {
        list.shift();
        job.onDone();
      }
    }
  }
}
