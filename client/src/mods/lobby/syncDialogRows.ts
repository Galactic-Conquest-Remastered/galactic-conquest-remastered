// Rows and import notes for the Sync mods dialog: missing mods first, and why an imported file did not help.
import type { ImportOutcome } from "../ModServices.js";
import type { LibraryMod, ServerModEntry, SyncState } from "../types.js";
import { formatBytes, modKey } from "./ModSyncLobbyViewMapper.js";

export type SyncDialogRow = {
  key: string;
  mod: ServerModEntry;
  /** True once a mod with this name and version is in the mods folder. */
  downloaded: boolean;
  /** "Downloaded", "Missing parts" for a pack with parts missing, or the mod's size while it is missing. */
  statusLabel: string;
};

/** One row per server mod: missing ones first, each group in list order. */
export function syncDialogRows(mods: readonly ServerModEntry[], states: readonly SyncState[]): SyncDialogRow[] {
  const byKey = new Map(states.map((state) => [modKey(state.name, state.version), state] as const));
  const rows = mods.map((mod) => {
    const key = modKey(mod.name, mod.version);
    const state = byKey.get(key);
    const downloaded = state?.status === "synced";
    return { key, mod, downloaded, statusLabel: rowLabel(downloaded, state?.incomplete === true, mod.fileSize) };
  });
  return [...rows.filter((row) => !row.downloaded), ...rows.filter((row) => row.downloaded)];
}

// Downloaded, Missing parts, or the size while missing.
function rowLabel(downloaded: boolean, incomplete: boolean, fileSize: number | undefined): string {
  if (downloaded) return "Downloaded";
  if (incomplete) return "Missing parts";
  return fileSize ? formatBytes(fileSize) : "";
}

/**
 * One line per imported file or mod that did not fill a lobby row: a failed file, another version of a lobby mod,
 * a pack with parts missing, or a mod this lobby does not use. Mods that match a row say nothing (their row turns
 * Downloaded), and neither do the parts of a pack, whether this import or an earlier one brought the pack in.
 */
export function importNotes(
  outcomes: readonly ImportOutcome[],
  mods: readonly ServerModEntry[],
  library: readonly LibraryMod[] = [],
): string[] {
  const wanted = new Set(mods.map((mod) => modKey(mod.name, mod.version)));
  const installedParts = library.flatMap((mod) => mod.parts ?? []);
  const notes: string[] = [];
  for (const outcome of outcomes) {
    if (outcome.error !== undefined) {
      notes.push(outcome.file ? `${outcome.file}: ${outcome.error}` : outcome.error);
      continue;
    }
    const packParts = new Set([...installedParts, ...outcome.mods.flatMap((mod) => mod.parts ?? [])]);
    for (const mod of outcome.mods) {
      if (packParts.has(mod.path)) continue;
      if (mod.missingParts?.length) {
        notes.push(`${mod.name} ${mod.version} is missing parts: ${mod.missingParts.join(", ")}.`);
        continue;
      }
      if (wanted.has(modKey(mod.name, mod.version))) continue;
      const other = mods.find((entry) => entry.name === mod.name);
      notes.push(
        other
          ? `${mod.name} ${mod.version} is a different version. This lobby needs ${other.version}.`
          : `${mod.name} ${mod.version} is not one of this lobby's mods.`,
      );
    }
  }
  return notes;
}
