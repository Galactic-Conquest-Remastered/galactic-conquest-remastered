// Tracks this machine's mod library against the server mod list; the player downloads each missing mod from Nexus.
import { hasNexusIds } from "./catalog/catalogEntries.js";
import { ModLibraryMetaStore } from "./catalog/LibraryMetaStore.js";
import { modKey } from "./lobby/ModSyncLobbyViewMapper.js";
import type { ModLibraryPort } from "./ports/ModLibraryPort.js";
import type { NexusDownloadProgress, ServerModEntry, SyncState, SyncStatus } from "./types.js";
import type { NexusPort } from "./ports/NexusPort.js";

export type ModSyncReport = { synced: number; total: number; status: SyncStatus };

type Reporter = (report: ModSyncReport) => void;

/** Identity of a whole server list (name + version per row, in order). */
export function modListKey(mods: readonly ServerModEntry[]): string {
  return mods.map((m) => modKey(m.name, m.version)).join("\n");
}

/**
 * Computes per-mod sync state and reports it to the server. Nothing downloads on its own: `download` opens a mod's
 * file in the Nexus window, and Nexus download events (from any page) move that mod to downloading, then synced.
 */
export class ModSyncCoordinator {
  private serverMods: ServerModEntry[] = [];
  private installed = new Set<string>();
  private readonly failures = new Map<string, string>();
  /** Download share (0..1) per mod key while its Nexus file downloads. */
  private readonly active = new Map<string, number>();
  private disposed = false;
  private listKey = "";
  private lastReportKey = "";
  private reporter: Reporter | null = null;
  private states: SyncState[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly unlisten: () => void;

  constructor(
    private readonly library: ModLibraryPort,
    private readonly nexus: NexusPort,
  ) {
    this.unlisten = nexus.onProgress((event) => void this.onProgress(event));
  }

  /** Where reports go (a reportModSync move); null stops reporting. */
  setReporter(reporter: Reporter | null): void {
    this.reporter = reporter;
  }

  /** Latest per-mod states in server list order. */
  getStates(): readonly SyncState[] {
    return this.states;
  }

  /** The server list this coordinator is syncing to. */
  getServerMods(): readonly ServerModEntry[] {
    return this.serverMods;
  }

  /** True when this list is the one adopted and every mod in it is installed. */
  isSyncedTo(mods: readonly ServerModEntry[]): boolean {
    if (mods.length === 0) return true;
    const key = modListKey(mods);
    if (key !== this.listKey || this.states.length !== mods.length) return false;
    return this.states.every((s) => s.status === "synced");
  }

  /** Registers a change listener; returns the unsubscribe. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Adopts a server list: rescans and reports.
   * `forceReport` re-sends an unchanged report because the server cleared it.
   */
  async setServerMods(mods: readonly ServerModEntry[], forceReport = false): Promise<void> {
    const nextKey = modListKey(mods);
    if (nextKey !== this.listKey) this.failures.clear();
    this.listKey = nextKey;
    this.serverMods = [...mods];
    const listed = new Set(this.serverMods.map((mod) => modKey(mod.name, mod.version)));
    for (const key of [...this.active.keys()]) {
      if (!listed.has(key)) this.active.delete(key);
    }
    await this.rescan();
    this.recompute();
    this.report(forceReport);
  }

  /** Rescans the library, for example after a download or an import. */
  async refresh(): Promise<void> {
    await this.rescan();
    this.recompute();
    this.report(false);
  }

  /** Opens one server mod's Nexus file for the player to download; the window closes once that download starts. */
  async download(mod: ServerModEntry): Promise<string | null> {
    if (!hasNexusIds(mod)) return "No Nexus file for this mod";
    for (const packed of this.serverModsIn(mod.nexusModId, mod.nexusFileId)) this.failures.delete(modKey(packed.name, packed.version));
    this.recompute();
    const opened = await this.nexus.openFileForDownload(mod.nexusModId, mod.nexusFileId);
    return opened.isErr ? opened.error.message : null;
  }

  /** Stops listening; an active download still finishes on the shell side. */
  dispose(): void {
    this.disposed = true;
    this.unlisten();
    this.listeners.clear();
    this.reporter = null;
  }

  /** Reads the library into the installed set; a failed scan keeps the last one. */
  private async rescan(): Promise<void> {
    const listed = await this.library.list();
    if (listed.isErr) return;
    this.installed = new Set(listed.value.map((m) => modKey(m.name, m.version)));
  }

  /** Rebuilds the per-mod states and notifies listeners. */
  private recompute(): void {
    this.states = this.serverMods.map((mod) => {
      const key = modKey(mod.name, mod.version);
      const identity = { name: mod.name, version: mod.version };
      if (this.installed.has(key)) return { ...identity, status: "synced" as const };
      const share = this.active.get(key);
      if (share !== undefined) return { ...identity, status: "downloading" as const, progress: share };
      const error = this.failures.get(key);
      if (error !== undefined) return { ...identity, status: "failed" as const, error };
      return { ...identity, status: "missing" as const };
    });
    for (const listener of this.listeners) listener();
  }

  /** Counts and overall status for the server report. */
  private summary(): ModSyncReport {
    const total = this.states.length;
    const synced = this.states.filter((s) => s.status === "synced").length;
    let status: SyncStatus = "missing";
    if (synced === total) status = "synced";
    else if (this.active.size > 0) status = "downloading";
    else if (this.states.some((s) => s.status === "failed")) status = "failed";
    return { synced, total, status };
  }

  /** Sends a report when it changed (or when forced). */
  private report(force: boolean): void {
    if (!this.reporter || this.disposed) return;
    const summary = this.summary();
    const key = `${this.listKey}|${summary.synced}|${summary.total}|${summary.status}`;
    if (!force && key === this.lastReportKey) return;
    this.lastReportKey = key;
    this.reporter(summary);
  }

  /** Every server mod packed in one Nexus file; one file can hold several (IOI ships its compatibility patch). */
  private serverModsIn(modId: number, fileId: number): ServerModEntry[] {
    return this.serverMods.filter((mod) => mod.nexusModId === modId && mod.nexusFileId === fileId);
  }

  /** Follows a Nexus download through to installed or failed, on every server mod that file holds. */
  private async onProgress(event: NexusDownloadProgress): Promise<void> {
    const packed = this.serverModsIn(event.modId, event.fileId);
    if (packed.length === 0 || this.disposed) return;
    const keys = packed.map((mod) => modKey(mod.name, mod.version));
    if (event.phase === "failed") {
      for (const key of keys) {
        this.active.delete(key);
        this.failures.set(key, event.error?.trim() || "Download failed");
      }
    } else if (event.phase === "done") {
      for (const key of keys) this.active.delete(key);
      await this.settle(packed, event.installed ?? []);
    } else {
      const share = event.totalBytes > 0 ? Math.min(1, event.receivedBytes / event.totalBytes) : 0;
      for (const key of keys) {
        this.failures.delete(key);
        this.active.set(key, event.phase === "extracting" ? 1 : share);
      }
    }
    this.recompute();
    this.report(false);
  }

  /** After a finished download: keeps the file's Nexus ids, or removes a file that held none of its server mods. */
  private async settle(packed: readonly ServerModEntry[], installed: readonly { name: string; version: string; path: string }[]): Promise<void> {
    const installedKeys = new Set(installed.map((m) => modKey(m.name, m.version)));
    const first = packed[0];
    const holdsAny = packed.some((mod) => installedKeys.has(modKey(mod.name, mod.version)));
    if (!holdsAny && installed.length > 0) await this.library.remove(installed.map((m) => m.path));
    await this.rescan();
    if (holdsAny && first) {
      ModLibraryMetaStore.instance.record(
        installed.map((item) => ({
          name: item.name,
          version: item.version,
          pictureUrl: first.pictureUrl,
          nexusModId: first.nexusModId,
          nexusFileId: first.nexusFileId,
        })),
      );
    }
    for (const mod of packed) {
      const key = modKey(mod.name, mod.version);
      if (!this.installed.has(key)) this.failures.set(key, `${mod.name} ${mod.version} was not in the downloaded file`);
    }
  }
}
