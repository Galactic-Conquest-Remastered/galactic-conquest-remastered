// Rows for the Sync mods dialog: missing mods first, each with its download state.
import { isLoginRequiredError } from "../browser/nexusBanner.js";
import type { ServerModEntry, SyncState, SyncStatus } from "../types.js";
import { formatBytes, modKey } from "./ModSyncLobbyViewMapper.js";

export type SyncDialogRow = {
  key: string;
  mod: ServerModEntry;
  status: SyncStatus;
  statusLabel: string;
  /** True while the mod still has to be downloaded (missing or failed). */
  canDownload: boolean;
};

// Missing and failed first, then downloading, then installed.
const ORDER: Record<SyncStatus, number> = { missing: 0, failed: 0, downloading: 1, synced: 2 };

/** One row per server mod, in list order within each status group. */
export function syncDialogRows(mods: readonly ServerModEntry[], states: readonly SyncState[]): SyncDialogRow[] {
  const byKey = new Map(states.map((state) => [modKey(state.name, state.version), state] as const));
  const rows = mods.map((mod) => {
    const key = modKey(mod.name, mod.version);
    const state = byKey.get(key);
    const status = state?.status ?? "missing";
    return {
      key,
      mod,
      status,
      statusLabel: rowLabel(status, state, mod.fileSize),
      canDownload: status === "missing" || status === "failed",
    };
  });
  const ranked = rows.map((row, index) => ({ row, index }));
  ranked.sort((a, b) => ORDER[a.row.status] - ORDER[b.row.status] || a.index - b.index);
  return ranked.map(({ row }) => row);
}

// Size while missing, percent while downloading, the failure, or Installed.
function rowLabel(status: SyncStatus, state: SyncState | undefined, fileSize: number | undefined): string {
  if (status === "synced") return "Installed";
  if (status === "downloading") return `${Math.floor((state?.progress ?? 0) * 100)}%`;
  if (status === "failed") {
    const error = state?.error?.trim();
    if (error && isLoginRequiredError(error)) return "Sign in to Nexus Mods";
    return error || "Failed";
  }
  return fileSize ? formatBytes(fileSize) : "";
}
