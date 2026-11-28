// Extra Nexus fields for installed mods (thumbnail, ids), keyed by name and version.
import { useSyncExternalStore } from "react";
import { isNexusImage } from "../browser/nexusBanner.js";
import { catalogModKey } from "./ModCatalogStore.js";
import type { LibraryMetaPort } from "./LibraryMetaPort.js";

/** Nexus extras stored next to a downloaded mod. */
export type LibraryModMeta = {
  name: string;
  version: string;
  pictureUrl?: string;
  nexusModId?: number;
  nexusFileId?: number;
  /** The player chose not to give this server mod a Nexus link; it stays out of synced lists. */
  noLink?: boolean;
};

type BrowserStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

const STORAGE_KEY = "gc.modLibraryMeta.v1";

/** Persisted, subscribable map of installed-mod Nexus extras. */
export class ModLibraryMetaStore {
  private static _instance: ModLibraryMetaStore | undefined;
  private rows: Map<string, LibraryModMeta>;
  private readonly listeners = new Set<() => void>();
  private port: LibraryMetaPort | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private storage: BrowserStorage | null, seed: readonly LibraryModMeta[] = []) {
    this.rows = mapFrom(this.load() ?? seed);
  }

  /** Shared store over localStorage until the shell attaches. */
  static get instance(): ModLibraryMetaStore {
    ModLibraryMetaStore._instance ??= new ModLibraryMetaStore(browserStorage());
    return ModLibraryMetaStore._instance;
  }

  /** Current rows; the map reference changes only on edit. */
  get = (): ReadonlyMap<string, LibraryModMeta> => this.rows;

  /** Registers a listener; returns the unsubscribe. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Reads meta from disk (disk wins; localStorage is copied over when disk is empty). */
  async attachDisk(port: LibraryMetaPort): Promise<void> {
    this.port = port;
    const loaded = await port.load();
    if (loaded.isOk && loaded.value.length > 0) {
      this.rows = mapFrom(loaded.value);
      this.storage = null;
      this.emit();
      return;
    }
    if (this.rows.size > 0) await this.persist(this.list());
    this.storage = null;
  }

  /** Thumbnail URL for a name+version, if we stored one. */
  pictureUrl(mod: { name: string; version: string }): string | undefined {
    return this.rows.get(catalogModKey(mod))?.pictureUrl;
  }

  /** Merges Nexus extras for downloaded or imported mods; Nexus ids clear an earlier "no link" choice. */
  record(mods: readonly LibraryModMeta[]): void {
    if (mods.length === 0) return;
    const next = new Map(this.rows);
    for (const mod of mods) {
      if (!mod.name || !mod.version) continue;
      const key = catalogModKey(mod);
      const prev = next.get(key);
      const pictureUrl = isNexusImage(mod.pictureUrl) ? mod.pictureUrl : prev?.pictureUrl;
      const nexusModId = mod.nexusModId ?? prev?.nexusModId;
      const nexusFileId = mod.nexusFileId ?? prev?.nexusFileId;
      const noLink = !mod.nexusModId && (mod.noLink ?? prev?.noLink ?? false);
      next.set(key, {
        name: mod.name,
        version: mod.version,
        ...(pictureUrl ? { pictureUrl } : {}),
        ...(nexusModId ? { nexusModId } : {}),
        ...(nexusFileId ? { nexusFileId } : {}),
        ...(noLink ? { noLink: true } : {}),
      });
    }
    this.commit(next);
  }

  /** Drops extras for mods that were deleted from disk. */
  drop(mods: readonly { name: string; version: string }[]): void {
    if (mods.length === 0) return;
    const next = new Map(this.rows);
    let changed = false;
    for (const mod of mods) {
      if (next.delete(catalogModKey(mod))) changed = true;
    }
    if (changed) this.commit(next);
  }

  /** Snapshot as an array for disk. */
  list(): LibraryModMeta[] {
    return [...this.rows.values()];
  }

  // Replaces the map, notifies, and writes.
  private commit(next: Map<string, LibraryModMeta>): void {
    this.rows = next;
    this.emit();
    void this.persist(this.list());
  }

  // Notifies subscribers.
  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  // Reads the localStorage snapshot.
  private load(): LibraryModMeta[] | null {
    if (!this.storage) return null;
    try {
      const raw = this.storage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(isRow) : null;
    } catch {
      return null;
    }
  }

  // Writes localStorage and, once attached, the disk file.
  private persist(rows: readonly LibraryModMeta[]): Promise<void> {
    this.storage?.setItem(STORAGE_KEY, JSON.stringify(rows));
    const port = this.port;
    if (!port) return Promise.resolve();
    this.writeChain = this.writeChain.then(async () => {
      await port.save(rows);
    });
    return this.writeChain;
  }
}

/** Subscribes a component to library meta edits. */
export function useLibraryMeta(): ReadonlyMap<string, LibraryModMeta> {
  return useSyncExternalStore(ModLibraryMetaStore.instance.subscribe, ModLibraryMetaStore.instance.get);
}

// localStorage when the window exists.
function browserStorage(): BrowserStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

// Builds the map from a list, last row wins.
function mapFrom(rows: readonly LibraryModMeta[]): Map<string, LibraryModMeta> {
  const map = new Map<string, LibraryModMeta>();
  for (const row of rows) {
    if (!isRow(row)) continue;
    map.set(catalogModKey(row), {
      name: row.name,
      version: row.version,
      ...(isNexusImage(row.pictureUrl) ? { pictureUrl: row.pictureUrl } : {}),
      ...(row.nexusModId ? { nexusModId: row.nexusModId } : {}),
      ...(row.nexusFileId ? { nexusFileId: row.nexusFileId } : {}),
      ...(row.noLink === true ? { noLink: true } : {}),
    });
  }
  return map;
}

// True when a parsed value is a usable meta row.
function isRow(value: unknown): value is LibraryModMeta {
  if (typeof value !== "object" || value === null) return false;
  const row = value as LibraryModMeta;
  return typeof row.name === "string" && row.name.length > 0 && typeof row.version === "string" && row.version.length > 0;
}
