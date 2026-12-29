// Planet bakes outliving the canvas that drew them: leaving the map disposes the renderer before the bakes expire.
import { WebGLRenderer } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlanetBaker } from "./PlanetBaker";
import { allRecipes } from "./recipes";

/** A WebGL2 context that accepts every call, enough for a real three renderer to set up, draw and free targets. */
function stubContext(canvas: HTMLCanvasElement) {
  const deletedFramebuffers = vi.fn();
  const calls: Record<string, (...args: unknown[]) => unknown> = {
    getContextAttributes: () => ({}),
    getExtension: () => null,
    getSupportedExtensions: () => [],
    getShaderPrecisionFormat: () => ({ precision: 23, rangeMin: 127, rangeMax: 127 }),
    getParameter: (name) => (name === "VERSION" ? "WebGL 2.0" : name === "SCISSOR_BOX" || name === "VIEWPORT" ? [0, 0, 1, 1] : 16),
    getProgramParameter: (_program, name) => (name === "LINK_STATUS" ? true : 0),
    getShaderParameter: () => true,
    getProgramInfoLog: () => "",
    getShaderInfoLog: () => "",
    isContextLost: () => false,
    deleteFramebuffer: deletedFramebuffers,
  };
  // Constants read back as their own names, so getParameter and friends can tell what was asked for.
  const context = new Proxy(
    { canvas },
    {
      get: (target, key) => {
        if (key in target) return target[key as keyof typeof target];
        const name = String(key);
        return /^[A-Z0-9_]+$/.test(name) ? name : (calls[name] ?? (() => ({})));
      },
    },
  ) as unknown as WebGL2RenderingContext;
  return { context, deletedFramebuffers };
}

function createRenderer() {
  const canvas = document.createElement("canvas");
  const { context, deletedFramebuffers } = stubContext(canvas);
  return { gl: new WebGLRenderer({ canvas, context }), deletedFramebuffers };
}

const recipe = allRecipes()[0]!;
const SCALE = 1 / 128;

describe("PlanetBaker", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("frees a released bake after its grace period", () => {
    const { gl, deletedFramebuffers } = createRenderer();
    PlanetBaker.instance.release(PlanetBaker.instance.acquire(gl, recipe, 0.1, SCALE));
    expect(deletedFramebuffers).not.toHaveBeenCalled();
    vi.runAllTimers();
    // Three cube targets of six faces each.
    expect(deletedFramebuffers).toHaveBeenCalledTimes(18);
    gl.dispose();
  });

  it("survives a canvas unmount that disposes the renderer while released bakes wait to be freed", () => {
    const { gl, deletedFramebuffers } = createRenderer();
    for (const seed of [0.2, 0.3]) PlanetBaker.instance.release(PlanetBaker.instance.acquire(gl, recipe, seed, SCALE));
    gl.dispose();
    expect(() => vi.runAllTimers()).not.toThrow();
    expect(deletedFramebuffers).toHaveBeenCalledTimes(36);
  });

  it("frees a bake still in use when its renderer is disposed, and ignores the late release", () => {
    const { gl, deletedFramebuffers } = createRenderer();
    const bake = PlanetBaker.instance.acquire(gl, recipe, 0.4, SCALE);
    gl.dispose();
    PlanetBaker.instance.release(bake);
    expect(() => vi.runAllTimers()).not.toThrow();
    expect(deletedFramebuffers).toHaveBeenCalledTimes(18);
    expect(PlanetBaker.instance.isComplete(bake)).toBe(false);
  });

  it("leaves another renderer's bakes alone", () => {
    const first = createRenderer();
    const second = createRenderer();
    const kept = PlanetBaker.instance.acquire(second.gl, recipe, 0.5, SCALE);
    PlanetBaker.instance.release(PlanetBaker.instance.acquire(first.gl, recipe, 0.5, SCALE));
    first.gl.dispose();
    vi.runAllTimers();
    expect(second.deletedFramebuffers).not.toHaveBeenCalled();
    expect(PlanetBaker.instance.isComplete(kept)).toBe(true);
    PlanetBaker.instance.release(kept);
    vi.runAllTimers();
    second.gl.dispose();
  });
});
