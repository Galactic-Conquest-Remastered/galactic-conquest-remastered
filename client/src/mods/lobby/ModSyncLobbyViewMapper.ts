// Counts the lobby's server mods this PC has installed.
import type { ServerModEntry, SyncState } from "../types.js";

export type ModSyncLobbyView = {
  /** Server mods installed on this PC. */
  installed: number;
  total: number;
};

export type ModSyncLobbyInputs = {
  serverMods: readonly ServerModEntry[];
  syncStates: readonly SyncState[];
};

/** Builds the lobby's synced count from the server list and this PC's sync states. */
export class ModSyncLobbyViewMapper {
  private static _instance: ModSyncLobbyViewMapper | undefined;

  private constructor() {}

  /** Shared mod sync view mapper. */
  static get instance(): ModSyncLobbyViewMapper {
    ModSyncLobbyViewMapper._instance ??= new ModSyncLobbyViewMapper();
    return ModSyncLobbyViewMapper._instance;
  }

  /** Installed and total counts for the lobby's mods panel. */
  build(inputs: ModSyncLobbyInputs): ModSyncLobbyView {
    const synced = new Set(inputs.syncStates.filter((row) => row.status === "synced").map((row) => modKey(row.name, row.version)));
    const installed = inputs.serverMods.filter((mod) => synced.has(modKey(mod.name, mod.version))).length;
    return { installed, total: inputs.serverMods.length };
  }
}

/** Stable row id from mod identity. */
export function modKey(name: string, version: string): string {
  return `${name}\0${version}`;
}

/** Human-readable byte size for mod rows. */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb >= 100) return `${Math.round(mb)} MB`;
  if (mb >= 10) return `${mb.toFixed(0)} MB`;
  return `${mb.toFixed(1)} MB`;
}
