// A sharp bake waits while the camera moves and is drawn once it stops.
import type { WebGLRenderer } from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PlanetBaker, type PlanetBake } from "./PlanetBaker";
import type { PlanetRecipe } from "./PlanetRecipe";
import type { PlanetMaterials } from "./planetShaders";
import { SharpBlend } from "./SharpBlend";

const bake = (key: string) => ({ key, cloudTexels: 1024 }) as PlanetBake;
const uniforms = Object.fromEntries(
  ["uAlbedo", "uRelief", "uClouds", "uAlbedoSharp", "uReliefSharp", "uCloudsSharp", "uSharpMix", "uCloudTexel"].map(
    (name) => [name, { value: null }],
  ),
);
const materials = { surface: { uniforms } } as unknown as PlanetMaterials;

describe("SharpBlend", () => {
  afterEach(() => vi.restoreAllMocks());

  it("draws nothing while paused and resumes the same bake afterwards", () => {
    const baker = PlanetBaker.instance;
    const acquire = vi.spyOn(baker, "acquireGradual").mockReturnValue(bake("sharp"));
    const advance = vi.spyOn(baker, "advance").mockReturnValue(1);
    vi.spyOn(baker, "isComplete").mockReturnValue(false);
    vi.spyOn(baker, "release").mockImplementation(() => undefined);
    const blend = new SharpBlend({} as WebGLRenderer, {} as PlanetRecipe, 0.1, {}, bake("base"));

    blend.want(1.5);
    blend.frame(materials, true);
    blend.frame(materials, true);
    expect(advance).not.toHaveBeenCalled();

    blend.frame(materials, false);
    expect(advance).toHaveBeenCalledOnce();
    expect(acquire).toHaveBeenCalledOnce();
  });
});
