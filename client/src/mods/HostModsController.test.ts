// HostModsController apply, remove, reorder, and lock rules.
import { describe, expect, it } from "vitest";
import { HostModsController } from "./HostModsController.js";
import type { ModCatalog } from "./catalog/ModCatalogStore.js";
import type { ServerModEntry } from "./types.js";

function harness(initial: ServerModEntry[] = [], canEdit = true) {
  let mods = initial;
  const state = { canEdit, writes: 0 };
  const controller = new HostModsController({
    getMods: () => mods,
    setMods: (next) => {
      mods = next;
      state.writes += 1;
    },
    canEdit: () => state.canEdit,
  });
  return { controller, state, mods: () => mods };
}

const catalog: ModCatalog = {
  id: "c1",
  name: "Pack",
  updatedAt: 0,
  mods: [
    { name: "A", version: "1", nexusModId: 1, nexusFileId: 10 },
    { name: "B", version: "2", nexusModId: 2, nexusFileId: 20 },
  ],
};

describe("HostModsController", () => {
  it("applies a catalog as a copy and clears with null", () => {
    const { controller, mods } = harness([{ name: "Old", version: "1", nexusModId: 9, nexusFileId: 90 }]);
    expect(controller.applyCatalog(catalog)).toBe(true);
    expect(mods()).toEqual(catalog.mods);
    expect(mods()[0]).not.toBe(catalog.mods[0]);
    expect(controller.applyCatalog(null)).toBe(true);
    expect(mods()).toEqual([]);
  });

  it("leaves cosmetic mods out when a catalog is applied", () => {
    let mods: ServerModEntry[] = [];
    const controller = new HostModsController({
      getMods: () => mods,
      setMods: (next) => {
        mods = next;
      },
      canEdit: () => true,
      isCosmetic: (mod) => mod.name === "B",
    });
    controller.applyCatalog(catalog);
    expect(mods.map((m) => m.name)).toEqual(["A"]);
  });

  it("keeps a catalog's unlinked server mods only in singleplayer, and keeps them through a reorder", () => {
    const withPack: ModCatalog = { ...catalog, mods: [{ name: "BF+", version: "1" }, ...catalog.mods] };
    const { controller, mods } = harness();
    controller.applyCatalog(withPack);
    expect(mods().map((m) => m.name)).toEqual(["A", "B"]);
    controller.applyCatalog(withPack, true);
    expect(mods()).toEqual([{ name: "BF+", version: "1" }, ...catalog.mods]);
    controller.reorder(0, 2);
    expect(mods().map((m) => m.name)).toEqual(["A", "B", "BF+"]);
  });

  it("removes and reorders", () => {
    const { controller, mods } = harness([
      { name: "A", version: "1", nexusModId: 1, nexusFileId: 10 },
      { name: "B", version: "1", nexusModId: 2, nexusFileId: 20 },
      { name: "C", version: "1", nexusModId: 3, nexusFileId: 30 },
    ]);
    expect(controller.reorder(0, 2)).toBe(true);
    expect(mods().map((m) => m.name)).toEqual(["B", "C", "A"]);
    expect(controller.remove("C\u00001")).toBe(true);
    expect(mods().map((m) => m.name)).toEqual(["B", "A"]);
  });

  it("drops local-scope rows and the scope field on replace", () => {
    const { controller, mods } = harness();
    controller.replace([
      { name: "A", version: "1", nexusModId: 1, nexusFileId: 10, scope: "server" },
      { name: "Skin", version: "1", nexusModId: 2, nexusFileId: 20, scope: "local" },
    ]);
    expect(mods()).toEqual([{ name: "A", version: "1", nexusModId: 1, nexusFileId: 10 }]);
  });

  it("refuses every edit when locked", () => {
    const { controller, state, mods } = harness([{ name: "A", version: "1", nexusModId: 1, nexusFileId: 10 }], false);
    expect(controller.applyCatalog(catalog)).toBe(false);
    expect(controller.remove("A\u00001")).toBe(false);
    expect(controller.reorder(0, 0)).toBe(false);
    expect(controller.replace([])).toBe(false);
    expect(state.writes).toBe(0);
    expect(mods()).toHaveLength(1);
  });
});
