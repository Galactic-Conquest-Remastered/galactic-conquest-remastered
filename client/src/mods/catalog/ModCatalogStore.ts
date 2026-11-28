// User-made mod collections: named, ordered lists of server and client-side mods; a campaign syncs the server ones.
import { useSyncExternalStore } from "react";
import { hasNexusIds, sanitizeCatalogMods, type IsCosmeticMod } from "./catalogEntries.js";
import type { CatalogPort } from "./CatalogPort.js";
import type { NexusPort } from "../ports/NexusPort.js";
import type { CatalogMod, ServerModEntry } from "../types.js";

/** A saved, named mod list: server mods (synced to joiners) and client-side mods (loaded only on this PC). */
export interface ModCatalog {
  id: string;
  name: string;
  mods: CatalogMod[];
  /** Epoch ms of the last edit. */
  updatedAt: number;
}

/** Minimal storage surface (localStorage or a test fake). */
export interface CatalogStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

const STORAGE_KEY = "gc.modCatalogs.v1";
const NAME_LIMIT = 60;

/** Name and version identify a mod, as in Kyber. */
export function catalogModKey(mod: { name: string; version: string }): string {
  return `${mod.name}\0${mod.version}`;
}

/** True for a client-side row: stored as local, or a cosmetic mod on this PC. */
export function isClientMod(mod: CatalogMod, isCosmetic: IsCosmeticMod = () => false): boolean {
  return mod.scope === "local" || isCosmetic(mod);
}

/** True for a server row that has no Nexus file yet, so it cannot sync. */
export function isUnlinkedMod(mod: CatalogMod, isCosmetic: IsCosmeticMod = () => false): boolean {
  return !isClientMod(mod, isCosmetic) && !hasNexusIds(mod);
}

/** True when two lists hold the same mods in the same order. */
export function sameModList(a: readonly CatalogMod[], b: readonly CatalogMod[]): boolean {
  return a.length === b.length && a.every((mod, i) => catalogModKey(mod) === catalogModKey(b[i]!));
}

/**
 * The mods a collection gives a campaign: its server rows, which must have both Nexus ids so other players can
 * download them, except in singleplayer. Client-side mods are left out.
 */
export function campaignMods(
  mods: readonly CatalogMod[],
  isCosmetic: IsCosmeticMod = () => false,
  singleplayer = false,
): ServerModEntry[] {
  const out: ServerModEntry[] = [];
  for (const mod of mods) {
    if (isClientMod(mod, isCosmetic) || (!singleplayer && !hasNexusIds(mod))) continue;
    const { scope: _scope, ...entry } = mod;
    out.push(entry);
  }
  return out;
}

/** Total known file size of a list, in bytes. */
export function catalogBytes(mods: readonly CatalogMod[]): number {
  return mods.reduce((sum, mod) => sum + (mod.fileSize ?? 0), 0);
}

/** True when a mod list contains IOI. */
export function hasRecommendedGameplayMod(mods: readonly { name: string }[]): boolean {
  return mods.some((mod) => {
    const name = mod.name.toLowerCase();
    return name.includes("instant online improvements") || /(?:^|[^a-z0-9])ioi(?:$|[^a-z0-9])/.test(name);
  });
}

/** True when a mod list contains Battlefront+ or one of its own add-ons (Battlefront Plus, BF+, BFPlus-…). */
export function hasBattlefrontPlus(mods: readonly { name: string }[]): boolean {
  return mods.some((mod) => /(?:battlefront|(?<![a-z0-9])bf)[ _-]?(?:\+|plus(?![a-z]))/i.test(mod.name));
}

/** Persisted, subscribable catalog list. Every edit replaces the array so React sees the change. */
export class ModCatalogStore {
  private static _instance: ModCatalogStore | undefined;
  private catalogs: ModCatalog[];
  private readonly listeners = new Set<() => void>();
  private port: CatalogPort | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private storage: CatalogStorage | null, seed: readonly ModCatalog[] = []) {
    this.catalogs = this.load() ?? [...seed];
  }

  /** Shared store over localStorage; plain in-memory when storage is unavailable. */
  static get instance(): ModCatalogStore {
    ModCatalogStore._instance ??= new ModCatalogStore(browserStorage());
    return ModCatalogStore._instance;
  }

  /** Current catalogs; the reference changes only on edit. */
  get = (): readonly ModCatalog[] => this.catalogs;

  /** Registers a listener; returns the unsubscribe. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Fills an empty store with sample catalogs (dev preview only; not saved). */
  seedIfEmpty(seed: readonly ModCatalog[]): void {
    if (this.catalogs.length > 0) return;
    this.catalogs = [...seed];
    for (const listener of this.listeners) listener();
  }

  /** Reads catalogs from disk (disk wins; localStorage is copied over when disk is empty). */
  async attachDisk(port: CatalogPort): Promise<void> {
    this.port = port;
    const loaded = await port.load();
    if (loaded.isOk && loaded.value.length > 0) {
      this.catalogs = loaded.value;
      this.storage = null;
      for (const listener of this.listeners) listener();
      return;
    }
    if (this.catalogs.length > 0) await this.persist(this.catalogs);
    this.storage = null;
  }

  /** Strips stored page URLs, resolving them to Nexus ids where Nexus has a file of that version. Edits made while
   * Nexus answers win: only a catalog whose mods are still the ones cleaned is replaced, and new catalogs stay. */
  async sanitize(nexus: NexusPort): Promise<void> {
    const cleaned = new Map<string, { before: string; mods: CatalogMod[] }>();
    for (const catalog of [...this.catalogs]) {
      const mods = await sanitizeCatalogMods(catalog.mods, nexus);
      const before = JSON.stringify(catalog.mods);
      if (JSON.stringify(mods) !== before) cleaned.set(catalog.id, { before, mods });
    }
    if (cleaned.size === 0) return;
    let changed = false;
    const next = this.catalogs.map((catalog) => {
      const done = cleaned.get(catalog.id);
      if (!done || JSON.stringify(catalog.mods) !== done.before) return catalog;
      changed = true;
      return { ...catalog, mods: done.mods };
    });
    if (changed) this.commit(next);
  }

  /** One catalog by id. */
  find(id: string): ModCatalog | undefined {
    return this.catalogs.find((catalog) => catalog.id === id);
  }

  /** Creates a catalog and returns it. */
  create(name: string, mods: readonly CatalogMod[] = []): ModCatalog {
    const catalog: ModCatalog = {
      id: newId(),
      name: cleanName(name) || "New collection",
      mods: dedupe(mods),
      updatedAt: Date.now(),
    };
    this.commit([...this.catalogs, catalog]);
    return catalog;
  }

  /** Renames a catalog; blank names are ignored. */
  rename(id: string, name: string): void {
    const next = cleanName(name);
    if (!next) return;
    this.edit(id, (catalog) => ({ ...catalog, name: next }));
  }

  /** Copies a catalog under "<name> (copy)". */
  duplicate(id: string): ModCatalog | undefined {
    const source = this.find(id);
    if (!source) return undefined;
    return this.create(`${source.name} (copy)`, source.mods);
  }

  /** Deletes a catalog. */
  remove(id: string): void {
    this.commit(this.catalogs.filter((catalog) => catalog.id !== id));
  }

  /** Appends mods that are not already listed; returns how many were added. */
  addMods(id: string, mods: readonly CatalogMod[]): number {
    const catalog = this.find(id);
    if (!catalog) return 0;
    const known = new Set(catalog.mods.map(catalogModKey));
    const fresh = dedupe(mods).filter((mod) => !known.has(catalogModKey(mod)));
    if (fresh.length === 0) return 0;
    this.edit(id, (current) => ({ ...current, mods: [...current.mods, ...fresh] }));
    return fresh.length;
  }

  /** Gives every collection row of this mod (server rows without a Nexus file) the Nexus ids and thumbnail. */
  linkMod(link: { name: string; version: string; nexusModId: number; nexusFileId: number; pictureUrl?: string }): void {
    const key = catalogModKey(link);
    let changed = false;
    const next = this.catalogs.map((catalog) => {
      if (!catalog.mods.some((mod) => catalogModKey(mod) === key && mod.scope !== "local" && !hasNexusIds(mod))) return catalog;
      changed = true;
      const mods = catalog.mods.map((mod) =>
        catalogModKey(mod) === key && mod.scope !== "local" && !hasNexusIds(mod)
          ? {
              ...mod,
              nexusModId: link.nexusModId,
              nexusFileId: link.nexusFileId,
              ...(link.pictureUrl ? { pictureUrl: link.pictureUrl } : {}),
            }
          : mod,
      );
      return { ...catalog, mods, updatedAt: Date.now() };
    });
    if (changed) this.commit(next);
  }

  /** Copies installed sizes onto matching collection rows, so a row saved with an old or partial size corrects itself. */
  syncSizes(installed: readonly { name: string; version: string; fileSize: number }[]): void {
    const sizes = new Map(installed.map((mod) => [catalogModKey(mod), mod.fileSize] as const));
    const stale = (mod: CatalogMod) => {
      const size = sizes.get(catalogModKey(mod));
      return size !== undefined && size !== mod.fileSize;
    };
    if (!this.catalogs.some((catalog) => catalog.mods.some(stale))) return;
    this.commit(
      this.catalogs.map((catalog) =>
        catalog.mods.some(stale)
          ? { ...catalog, mods: catalog.mods.map((mod) => (stale(mod) ? { ...mod, fileSize: sizes.get(catalogModKey(mod)) } : mod)) }
          : catalog,
      ),
    );
  }

  /** Drops one mod by name and version key. */
  removeMod(id: string, key: string): void {
    this.edit(id, (catalog) => ({ ...catalog, mods: catalog.mods.filter((mod) => catalogModKey(mod) !== key) }));
  }

  /** Moves one mod to a new load-order index, clamped to the list. */
  moveMod(id: string, from: number, to: number): void {
    this.edit(id, (catalog) => {
      if (from < 0 || from >= catalog.mods.length) return catalog;
      const mods = [...catalog.mods];
      const [item] = mods.splice(from, 1);
      if (!item) return catalog;
      mods.splice(Math.max(0, Math.min(to, mods.length)), 0, item);
      return { ...catalog, mods };
    });
  }

  /** Applies an edit to one catalog and stamps the time. */
  private edit(id: string, change: (catalog: ModCatalog) => ModCatalog): void {
    if (!this.find(id)) return;
    this.commit(
      this.catalogs.map((catalog) => (catalog.id === id ? { ...change(catalog), updatedAt: Date.now() } : catalog)),
    );
  }

  /** Swaps the list, saves it, and notifies. */
  private commit(next: ModCatalog[]): void {
    this.catalogs = next;
    try {
      this.storage?.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage full or blocked: the in-memory list still works this session.
    }
    void this.persist(next);
    for (const listener of this.listeners) listener();
  }

  /** Writes the list through the disk port, in order, ignoring a failed save. */
  private persist(next: ModCatalog[]): Promise<void> {
    const port = this.port;
    if (!port) return Promise.resolve();
    this.writeChain = this.writeChain.then(async () => {
      const result = await port.save(next);
      if (result.isErr) console.warn(result.error.message);
    });
    return this.writeChain;
  }

  /** Reads saved catalogs; null when absent or unreadable. */
  private load(): ModCatalog[] | null {
    try {
      const raw = this.storage?.getItem(STORAGE_KEY);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(isCatalog) : null;
    } catch {
      return null;
    }
  }
}

/** Live catalog list for React. */
export function useModCatalogs(): readonly ModCatalog[] {
  const store = ModCatalogStore.instance;
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

// Trims and caps a catalog name.
function cleanName(name: string): string {
  return name.trim().slice(0, NAME_LIMIT);
}

// Drops later duplicates by name and version.
function dedupe(mods: readonly CatalogMod[]): CatalogMod[] {
  const seen = new Set<string>();
  const out: CatalogMod[] = [];
  for (const mod of mods) {
    const key = catalogModKey(mod);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...mod });
  }
  return out;
}

// Random catalog id.
function newId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `cat-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

// Shape check for a saved catalog.
function isCatalog(value: unknown): value is ModCatalog {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === "string" &&
    typeof v.name === "string" &&
    Array.isArray(v.mods) &&
    v.mods.every((m) => typeof m === "object" && m !== null && typeof (m as { name?: unknown }).name === "string")
  );
}

// localStorage when the webview allows it.
function browserStorage(): CatalogStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}
