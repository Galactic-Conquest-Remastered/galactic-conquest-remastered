// Load-order edits and labels for host campaign mod settings.
import { nexusModPage } from "../catalog/catalogEntries.js";
import type { ModScope, ServerModEntry } from "../types.js";

export type ModSettingsEntry = ServerModEntry & { scope?: ModScope };

export type ModSyncCount = { synced: number; total: number };

export type ModSettingsRowView = {
  key: string;
  index: number;
  name: string;
  version: string;
  sizeLabel: string;
  scopeLabel: "Server" | "Local";
  syncLabel: string | null;
  pictureUrl?: string;
};

export type ModSettingsDetailView = {
  key: string;
  name: string;
  version: string;
  sizeLabel: string;
  loadOrderLabel: string;
  syncLabel: string | null;
  downloadingNow: number | null;
  link?: string;
  pictureUrl?: string;
};

/** Keys, reorder, remove, and display strings for settings mod rows. */
export class ModSettingsViewMapper {
  private static _instance: ModSettingsViewMapper | undefined;

  private constructor() {}

  /** Shared mod settings mapper. */
  static get instance(): ModSettingsViewMapper {
    ModSettingsViewMapper._instance ??= new ModSettingsViewMapper();
    return ModSettingsViewMapper._instance;
  }

  /** Stable row key from name and version. */
  modKey(mod: ModSettingsEntry): string {
    return `${mod.name}\0${mod.version}`;
  }

  /** Human-readable file size; em dash when unknown. */
  sizeLabel(bytes: number | undefined): string {
    if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return "—";
    const mb = bytes / (1024 * 1024);
    if (mb >= 100) return `${Math.round(mb)} MB`;
    if (mb >= 10) return `${mb.toFixed(0)} MB`;
    return `${mb.toFixed(1)} MB`;
  }

  /** Scope badge copy; defaults to server-side mods. */
  scopeLabel(scope: ModScope | undefined): "Server" | "Local" {
    return scope === "local" ? "Local" : "Server";
  }

  /** Lobby sync fraction like `41 / 44`. */
  syncCountLabel(count: ModSyncCount | undefined): string | null {
    if (!count || count.total <= 0) return null;
    return `${count.synced} / ${count.total}`;
  }

  /** List rows for the settings table. */
  rows(
    mods: readonly ModSettingsEntry[],
    syncCounts: Readonly<Record<string, ModSyncCount>> | undefined,
    showSync: boolean,
  ): ModSettingsRowView[] {
    return mods.map((mod, index) => {
      const key = this.modKey(mod);
      const sync = showSync ? this.syncCountLabel(syncCounts?.[key]) : null;
      return {
        key,
        index: index + 1,
        name: mod.name,
        version: mod.version,
        sizeLabel: this.sizeLabel(mod.fileSize),
        scopeLabel: this.scopeLabel(mod.scope),
        syncLabel: sync,
        pictureUrl: mod.pictureUrl,
      };
    });
  }

  /** Detail panel for one focused mod. */
  detail(
    mods: readonly ModSettingsEntry[],
    focusKey: string,
    syncCounts: Readonly<Record<string, ModSyncCount>> | undefined,
    showSync: boolean,
    downloadingNow: number | null,
  ): ModSettingsDetailView | null {
    const index = mods.findIndex((mod) => this.modKey(mod) === focusKey);
    if (index < 0) return null;
    const mod = mods[index]!;
    const key = this.modKey(mod);
    return {
      key,
      name: mod.name,
      version: mod.version,
      sizeLabel: this.sizeLabel(mod.fileSize),
      loadOrderLabel: `${index + 1} of ${mods.length}`,
      syncLabel: showSync ? this.syncCountLabel(syncCounts?.[key]) : null,
      downloadingNow: showSync ? downloadingNow : null,
      ...(mod.nexusModId ? { link: nexusModPage(mod.nexusModId) } : {}),
      pictureUrl: mod.pictureUrl,
    };
  }

  /** Drops one mod by key; no-op when missing. */
  removeMod(mods: readonly ModSettingsEntry[], key: string): ModSettingsEntry[] {
    return mods.filter((mod) => this.modKey(mod) !== key);
  }

  /** Moves one mod to a new index, clamped to the list. */
  moveMod(mods: readonly ModSettingsEntry[], fromIndex: number, toIndex: number): ModSettingsEntry[] {
    if (fromIndex < 0 || fromIndex >= mods.length) return [...mods];
    const next = [...mods];
    const [item] = next.splice(fromIndex, 1);
    if (!item) return [...mods];
    const clamped = Math.max(0, Math.min(toIndex, next.length));
    next.splice(clamped, 0, item);
    return next;
  }
}
