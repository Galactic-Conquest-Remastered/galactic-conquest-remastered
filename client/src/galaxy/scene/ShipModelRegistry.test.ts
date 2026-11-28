// Each built-in faction flies its own hull; unknown factions fall back to their side's default.
import { describe, expect, it } from "vitest";
import { ShipModelRegistry } from "./ShipModelRegistry.js";

const registry = ShipModelRegistry.instance;

describe("ShipModelRegistry", () => {
  it("maps each built-in faction to its hull", () => {
    expect(registry.forFaction("b", "galactic-empire").url).toBe("/ships/imperial-ii/scene.gltf");
    expect(registry.forFaction("b", "first-order").url).toBe("/ships/resurgent/scene.gltf");
    expect(registry.forFaction("a", "galactic-republic").url).toBe("/ships/venator/scene.gltf");
    expect(registry.forFaction("b", "separatist-alliance").url).toBe("/ships/providence/scene.gltf");
    expect(registry.forFaction("a", "rebel-alliance").url).toBe("/ships/mc80-home-one/scene.gltf");
    expect(registry.forFaction("a", "resistance").url).toBe("/ships/mc80-home-one/scene.gltf");
  });

  it("falls back to the side's hull for a custom or missing faction", () => {
    expect(registry.forFaction("a", "my-custom-faction").url).toBe("/ships/mc80-home-one/scene.gltf");
    expect(registry.forFaction("b", undefined).url).toBe("/ships/imperial-ii/scene.gltf");
  });
});
