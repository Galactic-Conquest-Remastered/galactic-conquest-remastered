// App-wide mod services: the library port (Tauri or fake), the sync coordinator, imports, and the hosting store.
import { isTauri } from "@tauri-apps/api/core";
import { isDevMockQuery } from "../galaxy/model/devMock.js";
import { mockLibrary } from "./catalog/mockCatalogs.js";
import { ModCatalogStore } from "./catalog/ModCatalogStore.js";
import { TauriCatalogPort } from "./catalog/CatalogPort.js";
import { ModSyncCoordinator } from "./ModSyncCoordinator.js";
import { FakeModLibrary, TauriModLibrary, type ModLibraryPort } from "./ports/ModLibraryPort.js";
import type { ImportProgress, LibraryMod } from "./types.js";

export type HostingInfo = { hostingMode: "local" | "dedicated"; modsEditable: boolean };

/** What importing one picked file did: the mods it added, or why it failed. */
export type ImportOutcome = { file: string; mods: readonly LibraryMod[]; error?: undefined } | { file: string; mods?: undefined; error: string };

// Mods stay locked until /gc/info says otherwise.
const DEFAULT_HOSTING: HostingInfo = { hostingMode: "local", modsEditable: false };

/** Small subscribable value holder for useSyncExternalStore. */
class Store<T> {
  private listeners = new Set<() => void>();

  constructor(private value: T) {}

  /** Current value; the reference only changes on set. */
  get = (): T => this.value;

  /** Replaces the value and notifies. */
  set(next: T): void {
    this.value = next;
    for (const listener of this.listeners) listener();
  }

  /** Registers a listener; returns the unsubscribe. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
}

/** Holds the library port and long-lived mod state shared by every screen. */
export class ModServices {
  private static _instance: ModServices | undefined;

  readonly library: ModLibraryPort;
  readonly coordinator: ModSyncCoordinator;
  readonly hosting = new Store<HostingInfo>(DEFAULT_HOSTING);
  /** Installed mods on disk; null until the first list() finishes. */
  readonly installed = new Store<readonly LibraryMod[] | null>(null);
  /** The file an import from this PC is copying in and its progress; null when none runs. Outlives the page. */
  readonly importing = new Store<ImportProgress | null>(null);

  private constructor(library: ModLibraryPort) {
    this.library = library;
    this.coordinator = new ModSyncCoordinator(library);
  }

  /** Shared services: Tauri ports on desktop, fakes for ?mock=1 and plain browsers. */
  static get instance(): ModServices {
    ModServices._instance ??= ModServices.create();
    return ModServices._instance;
  }

  /** Builds services over the given port (tests and the singleton). */
  static withPorts(library: ModLibraryPort): ModServices {
    return new ModServices(library);
  }

  /** Picks the real or fake library. */
  private static create(): ModServices {
    if (!isDevMockQuery() && isTauri()) {
      const services = new ModServices(TauriModLibrary.instance);
      void services.refreshLibrary();
      void ModCatalogStore.instance.attachDisk(TauriCatalogPort.instance);
      return services;
    }
    const seeded = mockLibrary();
    const services = new ModServices(new FakeModLibrary(seeded));
    services.installed.set(seeded);
    services.hosting.set({ hostingMode: "local", modsEditable: true });
    return services;
  }

  /** Relists the mods folder, publishes the snapshot, and corrects collection sizes from it. */
  async refreshLibrary(): Promise<ReturnType<ModLibraryPort["list"]>> {
    const result = await this.library.list();
    if (result.isOk) {
      this.installed.set(result.value);
      ModCatalogStore.instance.syncSizes(result.value);
    }
    return result;
  }

  /** Lists once if nothing is cached yet. */
  async ensureLibrary(): Promise<void> {
    if (this.installed.get() !== null) return;
    await this.refreshLibrary();
  }

  /** Puts hosting back to the locked default (a new session has not reported yet). */
  resetHosting(): void {
    this.hosting.set(DEFAULT_HOSTING);
  }

  /**
   * Opens the file picker and imports every picked mod file or archive, one at a time with progress, then relists
   * the library and the lobby's sync states. Null when the player cancelled the picker.
   */
  async pickAndImport(): Promise<ImportOutcome[] | null> {
    const picked = await this.library.pickImport();
    if (picked.isErr) return [{ file: "", error: picked.error.message }];
    if (!picked.value || picked.value.length === 0) return null;
    const outcomes: ImportOutcome[] = [];
    try {
      for (const source of picked.value) {
        const file = fileName(source);
        this.importing.set({ file, writtenBytes: 0, totalBytes: 0 });
        const imported = await this.library.importFrom(source, (progress) => this.importing.set(progress));
        outcomes.push(imported.isOk ? { file, mods: imported.value } : { file, error: imported.error.message });
      }
    } finally {
      this.importing.set(null);
    }
    await this.refreshLibrary();
    await this.coordinator.refresh();
    return outcomes;
  }
}

// Last path segment of a picked file.
function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}
