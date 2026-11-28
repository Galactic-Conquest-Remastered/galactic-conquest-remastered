// One persisted, subscribable collection id (or null) kept in local storage under a key.
import type { CatalogStorage } from "./ModCatalogStore.js";

/** A local, per-machine id choice; never sent to the server. */
export class LocalIdStore {
  private id: string | null;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly storage: CatalogStorage | null,
    private readonly key: string,
  ) {
    this.id = readId(storage, key);
  }

  /** The stored id, or null for none. */
  get = (): string | null => this.id;

  /** Sets the id and persists it. */
  set(id: string | null): void {
    if (id === this.id) return;
    this.id = id;
    try {
      this.storage?.setItem(this.key, JSON.stringify(id));
    } catch {
      // Storage may be blocked; the choice still holds for this run.
    }
    for (const listener of this.listeners) listener();
  }

  /** Registers a listener; returns the unsubscribe. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

/** localStorage when the webview allows it. */
export function browserStorage(): CatalogStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

// Reads the stored id; null when missing or malformed.
function readId(storage: CatalogStorage | null, key: string): string | null {
  try {
    const raw = storage?.getItem(key);
    const value: unknown = raw ? JSON.parse(raw) : null;
    return typeof value === "string" && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}
