// The collection a new campaign's settings pick on open, chosen on the Mods page (null = none).
import { useSyncExternalStore } from "react";
import { browserStorage, LocalIdStore } from "./LocalIdStore.js";
import type { CatalogStorage } from "./ModCatalogStore.js";

const STORAGE_KEY = "gc.defaultCollection.v1";

/** Local, per-machine default collection. Never sent to the server. */
export class DefaultCollection extends LocalIdStore {
  private static _instance: DefaultCollection | undefined;

  constructor(storage: CatalogStorage | null) {
    super(storage, STORAGE_KEY);
  }

  /** Shared store over localStorage; in-memory when storage is unavailable. */
  static get instance(): DefaultCollection {
    DefaultCollection._instance ??= new DefaultCollection(browserStorage());
    return DefaultCollection._instance;
  }

  /** Makes `id` the default, or clears it when it already is. */
  toggle(id: string): void {
    this.set(this.get() === id ? null : id);
  }
}

/** Default collection id for React. */
export function useDefaultCollectionId(): string | null {
  const store = DefaultCollection.instance;
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
