// App-wide mod services: ports (Tauri or fake), the sync coordinator, account and hosting stores.
import { isTauri } from "@tauri-apps/api/core";
import { isDevMockQuery } from "../galaxy/model/devMock.js";
import {
  MOCK_NEXUS_CATEGORIES,
  MOCK_NEXUS_DETAIL,
  MOCK_NEXUS_PAGE,
} from "./browser/nexusBrowserMock.js";
import { mockLibrary } from "./catalog/mockCatalogs.js";
import { ModCatalogStore } from "./catalog/ModCatalogStore.js";
import { TauriCatalogPort } from "./catalog/CatalogPort.js";
import { TauriLibraryMetaPort } from "./catalog/LibraryMetaPort.js";
import { ModLibraryMetaStore } from "./catalog/LibraryMetaStore.js";
import { ModSyncCoordinator } from "./ModSyncCoordinator.js";
import { FakeModLibrary, TauriModLibrary, type ModLibraryPort } from "./ports/ModLibraryPort.js";
import { FakeNexus, TauriNexus, type NexusPort } from "./ports/NexusPort.js";
import type { Result } from "true-myth";
import type { ImportProgress, LibraryMod, NexusAccount, NexusCategory, NexusDownloadProgress } from "./types.js";

export type HostingInfo = { hostingMode: "local" | "dedicated"; modsEditable: boolean };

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

/** Holds the ports and long-lived mod state shared by every screen. */
export class ModServices {
  private static _instance: ModServices | undefined;

  readonly library: ModLibraryPort;
  readonly nexus: NexusPort;
  readonly coordinator: ModSyncCoordinator;
  readonly categories = new Store<NexusCategory[]>([]);
  readonly account = new Store<NexusAccount | null>(null);
  /** False until the first saved-account lookup answers (signed in or not). */
  readonly accountChecked = new Store<boolean>(false);
  readonly hosting = new Store<HostingInfo>(DEFAULT_HOSTING);
  /** Last Nexus action error for the container to show. */
  readonly notice = new Store<string | null>(null);
  /** Installed mods on disk; null until the first list() finishes. */
  readonly installed = new Store<readonly LibraryMod[] | null>(null);
  /** The file an import from this PC is copying in and its progress; null when none runs. Outlives the page. */
  readonly importing = new Store<ImportProgress | null>(null);

  private constructor(library: ModLibraryPort, nexus: NexusPort) {
    this.library = library;
    this.nexus = nexus;
    this.coordinator = new ModSyncCoordinator(library, nexus);
    // Signing in or out inside the Nexus window updates the account everywhere; lives as long as the services.
    nexus.onAccountChanged(() => void this.refreshAccount());
    // A finished download lands on disk whatever screen is open, so the library relists here, not in a screen.
    nexus.onProgress((event) => {
      if (event.phase === "done" && event.installed?.length) void this.onDownloadInstalled(event, event.installed);
    });
  }

  /** Keeps a finished download's Nexus ids on the mods it installed, then relists the library and sync states. */
  private async onDownloadInstalled(event: NexusDownloadProgress, installed: readonly LibraryMod[]): Promise<void> {
    ModLibraryMetaStore.instance.record(
      installed.map((mod) => ({ name: mod.name, version: mod.version, nexusModId: event.modId, nexusFileId: event.fileId })),
    );
    await this.refreshLibrary();
    await this.coordinator.refresh();
  }

  /** Shared services: Tauri ports on desktop, fakes for ?mock=1 and plain browsers. */
  static get instance(): ModServices {
    ModServices._instance ??= ModServices.create();
    return ModServices._instance;
  }

  /** Builds services over the given ports (tests and the singleton). */
  static withPorts(library: ModLibraryPort, nexus: NexusPort): ModServices {
    return new ModServices(library, nexus);
  }

  /** Picks real or fake ports. */
  private static create(): ModServices {
    if (!isDevMockQuery() && isTauri()) {
      const services = new ModServices(TauriModLibrary.instance, TauriNexus.instance);
      void services.refreshLibrary();
      void ModCatalogStore.instance.attachDisk(TauriCatalogPort.instance).then(() =>
        ModCatalogStore.instance.sanitize(TauriNexus.instance),
      );
      void ModLibraryMetaStore.instance.attachDisk(TauriLibraryMetaPort.instance);
      return services;
    }
    const nexus = new FakeNexus();
    nexus.page = MOCK_NEXUS_PAGE;
    nexus.categoryList = MOCK_NEXUS_CATEGORIES;
    nexus.details.set(MOCK_NEXUS_DETAIL.modId, MOCK_NEXUS_DETAIL);
    const seeded = mockLibrary();
    const services = new ModServices(new FakeModLibrary(seeded), nexus);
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

  /** Loads the Nexus browse categories into the store; a failure keeps the list empty. */
  async loadCategories(): Promise<void> {
    const result = await this.nexus.categories();
    if (result.isOk) this.categories.set(result.value);
  }

  /** Puts hosting back to the locked default (a new session has not reported yet). */
  resetHosting(): void {
    this.hosting.set(DEFAULT_HOSTING);
  }

  /** Loads the saved Nexus account into the store. */
  async loadAccount(): Promise<void> {
    const status = await this.nexus.status();
    if (status.isOk) this.account.set(status.value);
    this.accountChecked.set(true);
  }

  /** Rereads the account after the Nexus window signed in or out. */
  private async refreshAccount(): Promise<void> {
    const status = await this.nexus.status();
    if (status.isOk) this.account.set(status.value);
  }

  /** Shows the in-app Nexus window, at `url` when given. */
  async openNexus(url?: string): Promise<void> {
    const opened = await this.nexus.openBrowser(url);
    if (opened.isErr) this.notice.set(opened.error.message);
  }

  /** Opens the Nexus window on its sign-in page and saves the account it signs in to; `closeAfter` closes the window
   * once signed in (the lobby), where the mod browser keeps it open on the Battlefront II mods. */
  async signIn(closeAfter = false): Promise<Result<NexusAccount | null, Error>> {
    return this.applySignIn(await this.nexus.signIn(closeAfter));
  }

  /** Saves a pasted API key and the account it belongs to. */
  async setApiKey(key: string): Promise<Result<NexusAccount | null, Error>> {
    return this.applySignIn(await this.nexus.setApiKey(key));
  }

  /** Publishes a sign-in outcome. */
  private applySignIn(result: Result<NexusAccount | null, Error>): Result<NexusAccount | null, Error> {
    if (result.isErr) {
      this.notice.set(result.error.message);
      return result;
    }
    this.account.set(result.value);
    return result;
  }
}
