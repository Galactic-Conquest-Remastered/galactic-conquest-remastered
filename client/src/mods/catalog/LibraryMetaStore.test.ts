// Library meta record, drop, and picture lookup.
import { describe, expect, it } from "vitest";
import { FakeLibraryMetaPort } from "./LibraryMetaPort.js";
import { ModLibraryMetaStore } from "./LibraryMetaStore.js";

const PIC = "https://staticdelivery.nexusmods.com/images/x.jpg";

describe("ModLibraryMetaStore", () => {
  it("records a thumbnail and drops it with the mod", () => {
    const store = new ModLibraryMetaStore(null);
    store.record([{ name: "Heroes", version: "1", pictureUrl: PIC, nexusModId: 9, nexusFileId: 90 }]);
    expect(store.pictureUrl({ name: "Heroes", version: "1" })).toBe(PIC);
    store.drop([{ name: "Heroes", version: "1" }]);
    expect(store.pictureUrl({ name: "Heroes", version: "1" })).toBeUndefined();
  });

  it("keeps a previous thumbnail when a later record has none", () => {
    const store = new ModLibraryMetaStore(null);
    store.record([{ name: "A", version: "1", pictureUrl: PIC }]);
    store.record([{ name: "A", version: "1", nexusModId: 3 }]);
    expect(store.pictureUrl({ name: "A", version: "1" })).toBe(PIC);
    expect(store.get().get("A\u00001")?.nexusModId).toBe(3);
  });

  it("rejects a non-Nexus image URL", () => {
    const store = new ModLibraryMetaStore(null);
    store.record([{ name: "A", version: "1", pictureUrl: "https://evil.example/x.png" }]);
    expect(store.pictureUrl({ name: "A", version: "1" })).toBeUndefined();
  });

  it("loads disk rows through the port", async () => {
    const port = new FakeLibraryMetaPort();
    port.rows = [{ name: "A", version: "1", pictureUrl: PIC }];
    const store = new ModLibraryMetaStore(null);
    await store.attachDisk(port);
    expect(store.pictureUrl({ name: "A", version: "1" })).toBe(PIC);
  });
});
