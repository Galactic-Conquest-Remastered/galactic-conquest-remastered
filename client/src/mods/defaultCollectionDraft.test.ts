// A fresh lobby draft starts on the Mods page's default collection, and nothing changes without one.
import { afterEach, describe, expect, it } from "vitest";
import { LocalLobbyDraft } from "../app/LocalLobbyDraft.js";
import { DefaultCollection } from "./catalog/DefaultCollection.js";
import { ModCatalogStore } from "./catalog/ModCatalogStore.js";
import { PickedCollection } from "./catalog/PickedCollection.js";
import { applyDefaultCollectionToDraft } from "./defaultCollectionDraft.js";

const MOD = { name: "EraLock", version: "4.3", nexusModId: 1, nexusFileId: 2 };

describe("applyDefaultCollectionToDraft", () => {
  afterEach(() => {
    DefaultCollection.instance.set(null);
    PickedCollection.instance.set(null);
    LocalLobbyDraft.instance.reset();
  });

  it("puts the default collection's mods on a fresh draft and picks it", () => {
    const catalog = ModCatalogStore.instance.create("Default set", [MOD]);
    DefaultCollection.instance.set(catalog.id);
    LocalLobbyDraft.instance.reset();
    applyDefaultCollectionToDraft();
    expect(LocalLobbyDraft.instance.getSnapshot().mods.map((mod) => mod.name)).toEqual(["EraLock"]);
    expect(PickedCollection.instance.get()).toBe(catalog.id);
  });

  it("leaves the draft and the pick alone when no default is set", () => {
    const other = ModCatalogStore.instance.create("Other", [MOD]);
    PickedCollection.instance.set(other.id);
    LocalLobbyDraft.instance.reset();
    applyDefaultCollectionToDraft();
    expect(LocalLobbyDraft.instance.getSnapshot().mods).toEqual([]);
    expect(PickedCollection.instance.get()).toBe(other.id);
  });
});
