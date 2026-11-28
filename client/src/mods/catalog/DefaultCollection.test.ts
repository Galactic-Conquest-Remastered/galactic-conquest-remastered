// DefaultCollection persistence and toggling.
import { describe, expect, it } from "vitest";
import { DefaultCollection } from "./DefaultCollection.js";
import type { CatalogStorage } from "./ModCatalogStore.js";

// In-memory storage fake.
function fakeStorage(): CatalogStorage {
  const data = new Map<string, string>();
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

describe("DefaultCollection", () => {
  it("toggles one default and persists it", () => {
    const storage = fakeStorage();
    const store = new DefaultCollection(storage);
    store.toggle("c1");
    expect(new DefaultCollection(storage).get()).toBe("c1");
    store.toggle("c2");
    expect(store.get()).toBe("c2");
    store.toggle("c2");
    expect(new DefaultCollection(storage).get()).toBeNull();
  });

  it("keeps the default apart from the picked collection", () => {
    const storage = fakeStorage();
    new DefaultCollection(storage).set("c1");
    storage.setItem("gc.pickedCollection.v1", JSON.stringify("c9"));
    expect(new DefaultCollection(storage).get()).toBe("c1");
  });
});
