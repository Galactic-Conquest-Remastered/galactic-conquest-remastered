// ModCatalogStore edits, persistence, and list matching.
import { describe, expect, it } from "vitest";
import { FakeNexus } from "../ports/NexusPort.js";
import { FakeCatalogPort } from "./CatalogPort.js";
import {
  ModCatalogStore,
  hasBattlefrontPlus,
  hasRecommendedGameplayMod,
  isUnlinkedMod,
  campaignMods,
  type CatalogStorage,
} from "./ModCatalogStore.js";

function fakeStorage(): CatalogStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

const mod = (name: string, version = "1"): { name: string; version: string; nexusModId: number; nexusFileId: number } => ({
  name,
  version,
  nexusModId: 1,
  nexusFileId: 1,
});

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

  it("sanitizes stored catalogs: keeps ids, looks up a page URL, drops the rest", async () => {
    const store = new ModCatalogStore(null);
    store.create("P", [{ name: "A", version: "1", nexusModId: 1, nexusFileId: 2 }]);
    const nexus = new FakeNexus();
    nexus.details.set(9, {
      modId: 9,
      name: "C",
      author: "",
      summary: "",
      endorsements: 0,
      downloads: 0,
      category: "Gameplay",
      likelyServerSide: true,
      version: "1.0",
      updatedAt: "",
      description: "",
      files: [{ fileId: 90, name: "main", version: "1.0", kind: "main", sizeBytes: 1, description: "" }],
    });
    (store.get()[0] as { mods: unknown[] }).mods.push({
      name: "C",
      version: "1.0",
      link: "https://www.nexusmods.com/starwarsbattlefront22017/mods/9",
    });
    await store.sanitize(nexus);
    expect(store.find(store.get()[0]!.id)?.mods).toEqual([
      { name: "A", version: "1", nexusModId: 1, nexusFileId: 2 },
      { name: "C", version: "1.0", nexusModId: 9, nexusFileId: 90 },
    ]);
  });

  it("stores client-side and unlinked server mods; multiplayer leaves both out, singleplayer keeps the unlinked one", () => {
    const store = new ModCatalogStore(null);
    const catalog = store.create("Mixed", [mod("A"), { name: "Skin", version: "1", scope: "local" }, { name: "NoIds", version: "1" }]);
    expect(store.find(catalog.id)?.mods.map((m) => m.name)).toEqual(["A", "Skin", "NoIds"]);
    expect(campaignMods(store.find(catalog.id)!.mods).map((m) => m.name)).toEqual(["A"]);
    expect(campaignMods(store.find(catalog.id)!.mods, undefined, true).map((m) => m.name)).toEqual(["A", "NoIds"]);
    expect(isUnlinkedMod({ name: "NoIds", version: "1" })).toBe(true);
    expect(isUnlinkedMod({ name: "Skin", version: "1", scope: "local" })).toBe(false);
  });

  it("links every unlinked row of a mod and leaves linked and client rows alone", () => {
    const store = new ModCatalogStore(null);
    const one = store.create("One", [{ name: "NoIds", version: "1", scope: "server" }, mod("A")]);
    const two = store.create("Two", [{ name: "NoIds", version: "1", scope: "local" }]);
    store.linkMod({ name: "NoIds", version: "1", nexusModId: 5, nexusFileId: 50 });
    expect(store.find(one.id)?.mods[0]).toEqual({ name: "NoIds", version: "1", scope: "server", nexusModId: 5, nexusFileId: 50 });
    expect(store.find(two.id)?.mods[0]).toEqual({ name: "NoIds", version: "1", scope: "local" });
    expect(campaignMods(store.find(one.id)!.mods).map((m) => m.name)).toEqual(["NoIds", "A"]);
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
