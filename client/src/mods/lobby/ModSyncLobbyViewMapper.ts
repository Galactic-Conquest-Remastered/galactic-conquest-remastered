// Sorts and counts lobby mod rows from server list + per-mod sync state.
import { isLoginRequiredError, isNexusImage } from "../browser/nexusBanner.js";
import { nexusModPage } from "../catalog/catalogEntries.js";
import type { ServerModEntry, SyncState, SyncStatus } from "../types.js";

export type ModSyncRowView = {
  key: string;
  name: string;
  version: string;
  fileSizeLabel: string;
  status: SyncStatus;
  progress?: number;
  statusLabel: string;
  link?: string;
  /** Nexus thumbnail (nexusmods.com https only). */
  pictureUrl?: string;
  /** 0..1 for the row's progress bar: 1 when synced, 0 when queued or failed. */
  barProgress: number;
  dimmed: boolean;
};

export type ModSyncLobbyView = {
  installed: number;
  total: number;
  missingCount: number;
  syncedCount: number;
  rows: ModSyncRowView[];
  /** 0..1 over all server mods, by bytes when sizes are known, else by count. */
  aggregateProgress: number;
  /** Total progress as a percent, e.g. "63%". */
  totalPercentLabel: string;
  downloadingCount: number;
  queuedCount: number;
  bytesLeftLabel: string;
  speedLabel: string;
  timeLeftLabel: string;
};

export type ModSyncLobbyInputs = {
  serverMods: readonly ServerModEntry[];
  syncStates: readonly SyncState[];
  speedBytesPerSec?: number;
};

const STATUS_RANK: Record<SyncStatus, number> = {
  missing: 0,
  failed: 1,
  downloading: 2,
  synced: 3,
};

/** Builds lobby mod list rows, filters, and aggregate download stats. */
export class ModSyncLobbyViewMapper {
  private static _instance: ModSyncLobbyViewMapper | undefined;

  private constructor() {}

  /** Shared mod sync view mapper. */
  static get instance(): ModSyncLobbyViewMapper {
    ModSyncLobbyViewMapper._instance ??= new ModSyncLobbyViewMapper();
    return ModSyncLobbyViewMapper._instance;
  }

  /** Full view model for the joiner mod sync overlay. */
  build(inputs: ModSyncLobbyInputs): ModSyncLobbyView {
    const syncByKey = new Map(
      inputs.syncStates.map((row) => [modKey(row.name, row.version), row] as const),
    );
    const rows = inputs.serverMods.map((entry) =>
      rowView(entry, syncByKey.get(modKey(entry.name, entry.version))),
    );
    rows.sort((a, b) => {
      const rank = STATUS_RANK[a.status] - STATUS_RANK[b.status];
      if (rank !== 0) return rank;
      return a.name.localeCompare(b.name);
    });

    const total = rows.length;
    const syncedCount = rows.filter((r) => r.status === "synced").length;
    const missingCount = total - syncedCount;
    const downloading = rows.filter((r) => r.status === "downloading");
    const queuedCount = rows.filter((r) => r.status === "missing").length;
    const downloadingCount = downloading.length;

    let bytesLeft = 0;
    for (const row of rows) {
      if (row.status !== "synced" && row.status !== "downloading") {
        bytesLeft += parseSizeFromServer(inputs.serverMods, row.key);
      } else if (row.status === "downloading") {
        const size = parseSizeFromServer(inputs.serverMods, row.key);
        const progress = row.progress ?? 0;
        bytesLeft += Math.max(0, size * (1 - progress));
      }
    }

    const speed = inputs.speedBytesPerSec ?? 0;
    const timeLeftSec = speed > 0 ? bytesLeft / speed : 0;
    const totalBytes = inputs.serverMods.reduce((sum, mod) => sum + (mod.fileSize ?? 0), 0);
    const byCount = total === 0 ? 1 : syncedCount / total;
    const sizeUnknownLeft = rows.some((row) => row.status !== "synced" && parseSizeFromServer(inputs.serverMods, row.key) === 0);
    const byBytes = totalBytes > 0 ? Math.min(1, Math.max(0, 1 - bytesLeft / totalBytes)) : byCount;
    const aggregateProgress = total === 0 ? 1 : sizeUnknownLeft ? Math.min(byBytes, byCount) : byBytes;

    return {
      installed: syncedCount,
      total,
      missingCount,
      syncedCount,
      rows,
      aggregateProgress,
      totalPercentLabel: `${Math.floor(aggregateProgress * 100)}%`,
      downloadingCount,
      queuedCount,
      bytesLeftLabel: formatBytes(bytesLeft),
      speedLabel: speed > 0 ? `${formatBytes(speed)}/s` : "—",
      timeLeftLabel: timeLeftSec > 0 ? formatDuration(timeLeftSec) : "—",
    };
  }
}

/** Stable row id from mod identity. */
export function modKey(name: string, version: string): string {
  return `${name}\0${version}`;
}

function rowView(entry: ServerModEntry, sync: SyncState | undefined): ModSyncRowView {
  const status = sync?.status ?? "missing";
  const fileSize = entry.fileSize ?? 0;
  const progress = sync?.progress;
  const key = modKey(entry.name, entry.version);
  return {
    key,
    name: entry.name,
    version: entry.version,
    fileSizeLabel: formatBytes(fileSize),
    status,
    progress,
    statusLabel: statusLabel(status, progress, fileSize, sync?.error),
    ...(entry.nexusModId ? { link: nexusModPage(entry.nexusModId) } : {}),
    ...(isNexusImage(entry.pictureUrl) ? { pictureUrl: entry.pictureUrl } : {}),
    barProgress: status === "synced" ? 1 : status === "downloading" ? (progress ?? 0) : 0,
    dimmed: status === "missing",
  };
}

function statusLabel(
  status: SyncStatus,
  progress: number | undefined,
  fileSize: number,
  error?: string,
): string {
  if (status === "downloading") {
    const pct = Math.round((progress ?? 0) * 100);
    const left = formatBytes(fileSize * (1 - (progress ?? 0)));
    return `${pct}% · ${left} left`;
  }
  if (status === "missing") return "Missing";
  if (status === "failed") {
    if (error && isLoginRequiredError(error)) return "Sign in to Nexus Mods";
    return error?.trim() || "Failed";
  }
  return "Synced";
}

function parseSizeFromServer(mods: readonly ServerModEntry[], key: string): number {
  const entry = mods.find((m) => modKey(m.name, m.version) === key);
  return entry?.fileSize ?? 0;
}

/** Human-readable byte size for mod tiles. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 100) return `${Math.round(mb)} MB`;
  if (mb >= 10) return `${mb.toFixed(0)} MB`;
  return `${mb.toFixed(1)} MB`;
}

/** Short duration for the side-panel time-left row. */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} sec`;
  const min = Math.round(seconds / 60);
  return min === 1 ? "1 min" : `${min} min`;
}
