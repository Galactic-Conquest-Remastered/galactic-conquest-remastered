// ModCatalogStore edits, persistence, and list matching.
import { describe, expect, it } from "vitest";
import { FakeCatalogPort } from "./CatalogPort.js";
import {
  ModCatalogStore,
  hasBattlefrontPlus,
  hasRecommendedGameplayMod,
  campaignMods,
  type CatalogStorage,
} from "./ModCatalogStore.js";

function fakeStorage(): CatalogStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

const mod = (name: string, version = "1"): { name: string; version: string } => ({ name, version });

describe("ModCatalogStore", () => {
  it("creates, renames, and deletes", () => {
    const store = new ModCatalogStore(null);
    const made = store.create("  Pack  ", [mod("A"), mod("A")]);
    expect(made.name).toBe("Pack");
    expect(made.mods).toHaveLength(1);
    store.rename(made.id, "Gameplay");
    store.rename(made.id, "   ");
    expect(store.find(made.id)?.name).toBe("Gameplay");
    store.remove(made.id);
    expect(store.get()).toHaveLength(0);
  });

  it("adds without duplicates and reorders", () => {
    const store = new ModCatalogStore(null);
    const { id } = store.create("P", [mod("A"), mod("B")]);
    expect(store.addMods(id, [mod("B"), mod("C")])).toBe(1);
    store.moveMod(id, 0, 2);
    expect(store.find(id)?.mods.map((m) => m.name)).toEqual(["B", "C", "A"]);
    store.removeMod(id, "C\u00001");
    expect(store.find(id)?.mods.map((m) => m.name)).toEqual(["B", "A"]);
  });

  it("duplicates under a new id", () => {
    const store = new ModCatalogStore(null);
    const src = store.create("P", [mod("A")]);
    const copy = store.duplicate(src.id)!;
    expect(copy.id).not.toBe(src.id);
    expect(copy.name).toBe("P (copy)");
    expect(copy.mods).toEqual(src.mods);
  });

  it("numbers new and duplicated collections whose name is taken", () => {
    const store = new ModCatalogStore(null);
    expect(store.create("New collection").name).toBe("New collection");
    expect(store.create("new collection ").name).toBe("new collection 2");
    expect(store.create("New collection").name).toBe("New collection 3");
    const src = store.create("P");
    expect(store.duplicate(src.id)?.name).toBe("P (copy)");
    expect(store.duplicate(src.id)?.name).toBe("P (copy 2)");
    const long = store.create("x".repeat(60));
    expect(store.create(long.name).name).toBe(`${"x".repeat(58)} 2`);
  });

  it("refuses a rename to a name another collection has", () => {
    const store = new ModCatalogStore(null);
    const a = store.create("Alpha");
    const b = store.create("Beta");
    expect(store.isNameTaken(" alpha ", b.id)).toBe(true);
    expect(store.isNameTaken("alpha", a.id)).toBe(false);
    expect(store.rename(b.id, "ALPHA")).toBe(false);
    expect(store.find(b.id)?.name).toBe("Beta");
    expect(store.rename(a.id, "ALPHA")).toBe(true);
    expect(store.find(a.id)?.name).toBe("ALPHA");
  });

  it("numbers repeated names in saved lists and writes them back", async () => {
    const storage = fakeStorage();
    const saved = [
      { id: "1", name: "Pack", mods: [], updatedAt: 1 },
      { id: "2", name: "pack", mods: [], updatedAt: 1 },
      { id: "3", name: "Pack 2", mods: [], updatedAt: 1 },
    ];
    storage.data.set("gc.modCatalogs.v1", JSON.stringify(saved));
    expect(new ModCatalogStore(storage).get().map((c) => c.name)).toEqual(["Pack", "pack 3", "Pack 2"]);
    expect(JSON.parse(storage.data.get("gc.modCatalogs.v1")!).map((c: { name: string }) => c.name)).toEqual([
      "Pack",
      "pack 3",
      "Pack 2",
    ]);
    const store = new ModCatalogStore(null);
    const port = new FakeCatalogPort();
    port.catalogs = [saved[0]!, saved[1]!];
    await store.attachDisk(port);
    expect(store.get().map((c) => c.name)).toEqual(["Pack", "pack 2"]);
    expect(port.catalogs.map((c) => c.name)).toEqual(["Pack", "pack 2"]);
  });

  it("persists across instances and ignores junk", () => {
    const storage = fakeStorage();
    new ModCatalogStore(storage).create("P", [mod("A")]);
    expect(new ModCatalogStore(storage).get().map((c) => c.name)).toEqual(["P"]);
    storage.data.set("gc.modCatalogs.v1", "not json");
    expect(new ModCatalogStore(storage).get()).toEqual([]);
  });

  it("notifies subscribers and changes the list reference", () => {
    const store = new ModCatalogStore(null);
    let calls = 0;
    store.subscribe(() => (calls += 1));
    const before = store.get();
    store.create("P");
    expect(calls).toBe(1);
    expect(store.get()).not.toBe(before);
  });

  it("loads disk catalogs over localStorage and writes later edits", async () => {
    const storage = fakeStorage();
    const store = new ModCatalogStore(storage);
    store.create("Local");
    const port = new FakeCatalogPort();
    port.catalogs = [{ id: "d", name: "Disk", mods: [], updatedAt: 1 }];
    await store.attachDisk(port);
    expect(store.get().map((c) => c.name)).toEqual(["Disk"]);
    store.create("New");
    await Promise.resolve();
    await Promise.resolve();
    expect(port.catalogs.map((c) => c.name)).toEqual(["Disk", "New"]);
  });

  it("stores client-side mods but leaves them out of the campaign list, which carries name, version and size only", () => {
    const store = new ModCatalogStore(null);
    const catalog = store.create("Mixed", [mod("A"), { name: "Skin", version: "1", scope: "local" }, { name: "B", version: "1", fileSize: 5 }]);
    expect(store.find(catalog.id)?.mods.map((m) => m.name)).toEqual(["A", "Skin", "B"]);
    const saved = { name: "Old", version: "1", nexusModId: 3, pictureUrl: "https://x" } as never;
    expect(campaignMods([...store.find(catalog.id)!.mods, saved])).toEqual([
      { name: "A", version: "1" },
      { name: "B", version: "1", fileSize: 5 },
      { name: "Old", version: "1" },
    ]);
  });

  it("detects Battlefront+ under its usual spellings", () => {
    for (const name of ["PM - Battlefront+ V8", "Battlefront Plus", "BF+", "BFPlus-CompatibilityPatch-20261011"]) {
      expect(hasBattlefrontPlus([mod(name)])).toBe(true);
    }
    expect(hasBattlefrontPlus([mod("Battlefront Visuals"), mod("Battlefront Plush Toys"), mod("IOI")])).toBe(false);
  });

  it("detects IOI in a mod list and ignores Battlefront+", () => {
    expect(hasRecommendedGameplayMod([])).toBe(false);
    expect(hasRecommendedGameplayMod([mod("BetterSabers"), mod("IA Improvements")])).toBe(false);
    expect(hasRecommendedGameplayMod([mod("Skin"), mod("IOI - Instant Online Improvements V7.02")])).toBe(true);
    expect(hasRecommendedGameplayMod([mod("PM - Battlefront+ V8")])).toBe(false);
    expect(hasRecommendedGameplayMod([mod("Battlefront Plus")])).toBe(false);
  });
});

describe("ModCatalogStore.syncSizes", () => {
  it("copies installed sizes onto matching rows and leaves others alone", () => {
    const store = new ModCatalogStore(null);
    const catalog = store.create("Packs", [
      { name: "Battlefront Plus", version: "11.1.02a", scope: "server", fileSize: 1_000_000 },
      { name: "Other", version: "1", scope: "server", fileSize: 5 },
    ]);
    store.syncSizes([{ name: "Battlefront Plus", version: "11.1.02a", fileSize: 597_000_000 }]);
    expect(store.find(catalog.id)?.mods.map((mod) => mod.fileSize)).toEqual([597_000_000, 5]);
  });
});
