// Tracks this machine's mod library against the server mod list; the player imports each missing mod themselves.
import { modKey } from "./lobby/ModSyncLobbyViewMapper.js";
import type { ModLibraryPort } from "./ports/ModLibraryPort.js";
import type { ServerModEntry, SyncState, SyncStatus } from "./types.js";

export type ModSyncReport = { synced: number; total: number; status: SyncStatus };

type Reporter = (report: ModSyncReport) => void;

/** Identity of a whole server list (name + version per row, in order). */
export function modListKey(mods: readonly ServerModEntry[]): string {
  return mods.map((m) => modKey(m.name, m.version)).join("\n");
}

/**
 * Computes per-mod sync state and reports it to the server. A server mod is synced when a mod with the same name
 * and version is in the mods folder, however it got there (an import here, or Kyber's own downloads). A pack with
 * missing parts counts as missing.
 */
export class ModSyncCoordinator {
  private serverMods: ServerModEntry[] = [];
  private installed = new Set<string>();
  /** Packs in the mods folder with parts missing. */
  private incomplete = new Set<string>();
  private disposed = false;
  private listKey = "";
  private lastReportKey = "";
  private reporter: Reporter | null = null;
  private states: SyncState[] = [];
  private readonly listeners = new Set<() => void>();

  constructor(private readonly library: ModLibraryPort) {}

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
    this.listKey = modListKey(mods);
    this.serverMods = [...mods];
    await this.rescan();
    this.recompute();
    this.report(forceReport);
  }

  /** Rescans the library, for example after an import. */
  async refresh(): Promise<void> {
    await this.rescan();
    this.recompute();
    this.report(false);
  }

  /** Stops reporting and notifying. */
  dispose(): void {
    this.disposed = true;
    this.listeners.clear();
    this.reporter = null;
  }

  /** Reads the library into the installed set; a failed scan keeps the last one. */
  private async rescan(): Promise<void> {
    const listed = await this.library.list();
    if (listed.isErr) return;
    const whole = listed.value.filter((m) => !m.missingParts?.length);
    this.installed = new Set(whole.map((m) => modKey(m.name, m.version)));
    this.incomplete = new Set(listed.value.filter((m) => m.missingParts?.length).map((m) => modKey(m.name, m.version)));
  }

  /** Rebuilds the per-mod states and notifies listeners. */
  private recompute(): void {
    this.states = this.serverMods.map((mod) => {
      const key = modKey(mod.name, mod.version);
      if (this.installed.has(key)) return { name: mod.name, version: mod.version, status: "synced" as const };
      return { name: mod.name, version: mod.version, status: "missing" as const, ...(this.incomplete.has(key) ? { incomplete: true } : {}) };
    });
    for (const listener of this.listeners) listener();
  }

  /** Counts and overall status for the server report. */
  private summary(): ModSyncReport {
    const total = this.states.length;
    const synced = this.states.filter((s) => s.status === "synced").length;
    return { synced, total, status: synced === total ? "synced" : "missing" };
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
}
