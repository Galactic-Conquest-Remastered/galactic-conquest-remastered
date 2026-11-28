// PickedCollection persistence and lookup.
import { describe, expect, it } from "vitest";
import type { CatalogStorage, ModCatalog } from "./ModCatalogStore.js";
import { PickedCollection, pickedCatalog } from "./PickedCollection.js";

// In-memory storage fake.
function fakeStorage(): CatalogStorage & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

describe("PickedCollection", () => {
  it("persists the pick and notifies", () => {
    const storage = fakeStorage();
    const store = new PickedCollection(storage);
    let calls = 0;
    store.subscribe(() => (calls += 1));
    store.set("c1");
    store.set("c1");
    expect(calls).toBe(1);
    expect(new PickedCollection(storage).get()).toBe("c1");
    store.set(null);
    expect(new PickedCollection(storage).get()).toBeNull();
  });

  it("ignores a malformed stored value", () => {
    const storage = fakeStorage();
    storage.setItem("gc.pickedCollection.v1", "{bad");
    expect(new PickedCollection(storage).get()).toBeNull();
  });

  it("finds the picked catalog", () => {
    const c: ModCatalog = { id: "c1", name: "C", updatedAt: 0, mods: [] };
    expect(pickedCatalog([c], "c1")).toBe(c);
    expect(pickedCatalog([c], "gone")).toBeUndefined();
    expect(pickedCatalog([c], null)).toBeUndefined();
  });
});
