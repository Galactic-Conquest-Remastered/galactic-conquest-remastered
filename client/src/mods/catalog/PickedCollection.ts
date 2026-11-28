// This player's own picked mod collection: the host's source for synced mods, and everyone's cosmetics.
import { useSyncExternalStore } from "react";
import { browserStorage, LocalIdStore } from "./LocalIdStore.js";
import type { CatalogStorage, ModCatalog } from "./ModCatalogStore.js";

const STORAGE_KEY = "gc.pickedCollection.v1";

/** Local, per-machine pick of one saved collection (null = no mods). Never sent to the server. */
export class PickedCollection extends LocalIdStore {
  private static _instance: PickedCollection | undefined;

  constructor(storage: CatalogStorage | null) {
    super(storage, STORAGE_KEY);
  }

  /** Shared store over localStorage; in-memory when storage is unavailable. */
  static get instance(): PickedCollection {
    PickedCollection._instance ??= new PickedCollection(browserStorage());
    return PickedCollection._instance;
  }
}

/** The picked collection among the saved ones; undefined when none is picked or it was deleted. */
export function pickedCatalog(catalogs: readonly ModCatalog[], id: string | null): ModCatalog | undefined {
  return id === null ? undefined : catalogs.find((catalog) => catalog.id === id);
}

/** Picked collection id for React. */
export function usePickedCollectionId(): string | null {
  const store = PickedCollection.instance;
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
