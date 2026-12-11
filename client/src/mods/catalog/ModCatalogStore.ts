// User-made mod collections: named, ordered lists of server and client-side mods; a campaign syncs the server ones.
import { useSyncExternalStore } from "react";
import type { IsCosmeticMod } from "./catalogEntries.js";
import type { CatalogPort } from "./CatalogPort.js";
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
const DEFAULT_NAME = "New collection";

/** Name and version identify a mod, as in Kyber. */
export function catalogModKey(mod: { name: string; version: string }): string {
  return `${mod.name}\0${mod.version}`;
}

/** True for a client-side row: stored as local, or a cosmetic mod on this PC. */
export function isClientMod(mod: CatalogMod, isCosmetic: IsCosmeticMod = () => false): boolean {
  return mod.scope === "local" || isCosmetic(mod);
}

/** True when two lists hold the same mods in the same order. */
export function sameModList(a: readonly CatalogMod[], b: readonly CatalogMod[]): boolean {
  return a.length === b.length && a.every((mod, i) => catalogModKey(mod) === catalogModKey(b[i]!));
}

/** The mods a collection gives a campaign: its server rows as name, version and size. Client-side mods are left out. */
export function campaignMods(mods: readonly CatalogMod[], isCosmetic: IsCosmeticMod = () => false): ServerModEntry[] {
  return mods
    .filter((mod) => !isClientMod(mod, isCosmetic))
    .map((mod) => ({ name: mod.name, version: mod.version, ...(mod.fileSize !== undefined ? { fileSize: mod.fileSize } : {}) }));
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

/** True when a mod list has a mod that fixes gameplay and bots: IOI or Battlefront+. */
export function hasGameplayFixMod(mods: readonly { name: string }[]): boolean {
  return hasRecommendedGameplayMod(mods) || hasBattlefrontPlus(mods);
}

/** Persisted, subscribable catalog list. Every edit replaces the array so React sees the change. */
export class ModCatalogStore {
  private static _instance: ModCatalogStore | undefined;
  private catalogs: ModCatalog[];
  private readonly listeners = new Set<() => void>();
  private port: CatalogPort | null = null;
  private writeChain: Promise<void> = Promise.resolve();

  constructor(private storage: CatalogStorage | null, seed: readonly ModCatalog[] = []) {
    const loaded = this.load();
    this.catalogs = loaded ? withUniqueNames(loaded) : [...seed];
    if (loaded && this.catalogs !== loaded) this.writeStorage(this.catalogs);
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
    this.catalogs = withUniqueNames([...seed]);
    for (const listener of this.listeners) listener();
  }

  /** Reads catalogs from disk (disk wins; localStorage is copied over when disk is empty). */
  async attachDisk(port: CatalogPort): Promise<void> {
    this.port = port;
    const loaded = await port.load();
    if (loaded.isOk && loaded.value.length > 0) {
      this.catalogs = withUniqueNames(loaded.value);
      this.storage = null;
      if (this.catalogs !== loaded.value) await this.persist(this.catalogs);
      for (const listener of this.listeners) listener();
      return;
    }
    if (this.catalogs.length > 0) await this.persist(this.catalogs);
    this.storage = null;
  }

  /** One catalog by id. */
  find(id: string): ModCatalog | undefined {
    return this.catalogs.find((catalog) => catalog.id === id);
  }

  /** Creates a catalog and returns it; a taken name is numbered ("New collection 2"). */
  create(name: string, mods: readonly CatalogMod[] = []): ModCatalog {
    const base = cleanName(name) || DEFAULT_NAME;
    return this.add(firstFreeName(takenNames(this.catalogs), (n) => (n === 1 ? base : fitName(base, ` ${n}`))), mods);
  }

  /** True when another catalog already uses this name (trimmed, any case). */
  isNameTaken(name: string, exceptId?: string): boolean {
    const key = nameKey(cleanName(name));
    return this.catalogs.some((catalog) => catalog.id !== exceptId && nameKey(catalog.name) === key);
  }

  /** Renames a catalog; returns false and changes nothing when the name is blank or another catalog has it. */
  rename(id: string, name: string): boolean {
    const next = cleanName(name);
    if (!next || !this.find(id) || this.isNameTaken(next, id)) return false;
    this.edit(id, (catalog) => ({ ...catalog, name: next }));
    return true;
  }

  /** Copies a catalog under "<name> (copy)", then "(copy 2)" and on when taken. */
  duplicate(id: string): ModCatalog | undefined {
    const source = this.find(id);
    if (!source) return undefined;
    const label = (n: number) => fitName(source.name, n === 1 ? " (copy)" : ` (copy ${n})`);
    return this.add(firstFreeName(takenNames(this.catalogs), label), source.mods);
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

  /** Appends a catalog under an already unique name. */
  private add(name: string, mods: readonly CatalogMod[]): ModCatalog {
    const catalog: ModCatalog = { id: newId(), name, mods: dedupe(mods), updatedAt: Date.now() };
    this.commit([...this.catalogs, catalog]);
    return catalog;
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
    this.writeStorage(next);
    void this.persist(next);
    for (const listener of this.listeners) listener();
  }

  /** Saves the list to localStorage while that is still the store. */
  private writeStorage(next: readonly ModCatalog[]): void {
    try {
      this.storage?.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage full or blocked: the in-memory list still works this session.
    }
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

// Comparison key for a catalog name: trimmed, case-folded.
function nameKey(name: string): string {
  return name.trim().toLocaleLowerCase();
}

// Name keys of every catalog in a list.
function takenNames(catalogs: readonly ModCatalog[]): Set<string> {
  return new Set(catalogs.map((catalog) => nameKey(catalog.name)));
}

// Cuts `base` so `base + suffix` fits the name limit.
function fitName(base: string, suffix: string): string {
  return base.slice(0, NAME_LIMIT - suffix.length).trimEnd() + suffix;
}

// First label(1), label(2)… whose key is not taken.
function firstFreeName(taken: ReadonlySet<string>, label: (n: number) => string): string {
  for (let n = 1; ; n += 1) {
    const name = label(n);
    if (!taken.has(nameKey(name))) return name;
  }
}

// Numbers later catalogs that repeat an earlier name ("Pack", "Pack 2"); returns the same array when all are unique.
function withUniqueNames(catalogs: ModCatalog[]): ModCatalog[] {
  const keys = catalogs.map((catalog) => nameKey(catalog.name));
  if (new Set(keys).size === keys.length) return catalogs;
  const taken = new Set(keys);
  const seen = new Set<string>();
  return catalogs.map((catalog, i) => {
    const key = keys[i]!;
    if (!seen.has(key)) {
      seen.add(key);
      return catalog;
    }
    const base = cleanName(catalog.name);
    const name = firstFreeName(taken, (n) => fitName(base, ` ${n + 1}`));
    taken.add(nameKey(name));
    return { ...catalog, name };
  });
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
