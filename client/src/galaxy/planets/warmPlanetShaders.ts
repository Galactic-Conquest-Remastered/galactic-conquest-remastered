// Startup warm-up: compiles every planet bake shader in a throwaway WebGL context.
import { WebGLRenderer } from "three";
import { cheapMapPlanets } from "./cheapMapPlanets";
import { PlanetBaker } from "./PlanetBaker";
import { allRecipes } from "./recipes";

// The GPU process caches linked programs by source, so the map's own context links these from cache when it opens.
export async function warmPlanetShaders(): Promise<void> {
  if (cheapMapPlanets()) return;
  const gl = new WebGLRenderer({ canvas: document.createElement("canvas") });
  try {
    await Promise.all(allRecipes().map((recipe) => PlanetBaker.instance.prepare(gl, recipe)));
  } finally {
    gl.dispose();
    gl.forceContextLoss();
  }
}
