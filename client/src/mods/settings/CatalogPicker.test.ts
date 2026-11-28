// Which collection the campaign settings picker shows as selected.
import { describe, expect, it } from "vitest";
import type { ModCatalog } from "../catalog/ModCatalogStore.js";
import { activeCatalog, CATALOG_CUSTOM, CATALOG_NONE, catalogFocusForMods, catalogFocusKey } from "./CatalogPicker.js";

const mod = (name: string) => ({ name, version: "1", nexusModId: 1, nexusFileId: 1 });
const skin = (m: { name: string }) => m.name === "Skin";
const pack: ModCatalog = { id: "pack", name: "Pack", updatedAt: 0, mods: [mod("Skin"), mod("X"), mod("Y")] };
const twin: ModCatalog = { id: "twin", name: "Twin", updatedAt: 0, mods: [mod("X"), mod("Y")] };
const skins: ModCatalog = { id: "skins", name: "Skins", updatedAt: 0, mods: [mod("Skin")] };
const all = [twin, pack, skins];

describe("activeCatalog", () => {
  it("selects the picked collection, not the first one with the same synced mods", () => {
    expect(activeCatalog(all, [mod("X"), mod("Y")], "pack", skin)?.id).toBe("pack");
    expect(activeCatalog(all, [mod("X"), mod("Y")], "twin", skin)?.id).toBe("twin");
  });

  it("drops a pick whose synced mods are not the campaign list", () => {
    expect(activeCatalog(all, [mod("Z")], "pack", skin)).toBeUndefined();
    expect(activeCatalog(all, [mod("X"), mod("Y")], null, skin)).toBeUndefined();
    expect(activeCatalog(all, [mod("X"), mod("Y")], "deleted", skin)).toBeUndefined();
  });

  it("keeps a cosmetic-only pick with an empty campaign list", () => {
    expect(activeCatalog(all, [], "skins", skin)?.id).toBe("skins");
    expect(catalogFocusForMods([], all, "skins", skin)).toBe(catalogFocusKey("skins"));
  });

  it("falls back to No mods or the current list", () => {
    expect(catalogFocusForMods([], all, null, skin)).toBe(CATALOG_NONE);
    expect(catalogFocusForMods([mod("Z")], all, "pack", skin)).toBe(CATALOG_CUSTOM);
  });
});
