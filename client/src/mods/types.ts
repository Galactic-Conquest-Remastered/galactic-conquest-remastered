// Shared contract for the local mod library and lobby mod sync.

/** Frosty header categories Kyber treats as server-side (lowercased). */
export const SERVER_SIDE_CATEGORIES = ["gameplay", "maps", "map"] as const;

/** Name + version identify a mod, as in Kyber. */
export interface ModIdentity {
  name: string;
  version: string;
}

/** server = must match the host; local = cosmetic, never synced. */
export type ModScope = "server" | "local";

/** A mod found in the mods folder (read from its .fbmod header or .fbcollection manifest). */
export interface LibraryMod extends ModIdentity {
  /** Raw Frosty header category. */
  category: string;
  scope: ModScope;
  /** Page link the mod author put in the header (format v5+). */
  link?: string;
  /** Bytes on disk; a pack counts its installed parts too. */
  fileSize: number;
  /** Absolute path of the .fbmod or .fbcollection. */
  path: string;
  /** A collection's installed member files (absolute paths); absent for a single mod. */
  parts?: string[];
  /** A collection's member files that are missing or unreadable; absent when the pack is complete. */
  missingParts?: string[];
}

/** Emitted by the shell as "mods-import-progress" while an import from this PC copies a file in. */
export interface ImportProgress {
  /** Name of the mod file or archive being copied in. */
  file: string;
  writtenBytes: number;
  /** Expected bytes; 0 when unknown (RAR archives). */
  totalBytes: number;
}

/** What importing one picked file did: the mods it added, or why it failed (shell `ImportOutcome`). */
export type ImportOutcome = { file: string; mods: readonly LibraryMod[]; error?: undefined } | { file: string; mods?: undefined; error: string };

/** Per-mod sync state as players report it to the server; this app reports only synced or missing. */
export type SyncStatus = "synced" | "missing" | "downloading" | "failed";

/** One server mod's state on this PC: installed or not. */
export interface SyncState extends ModIdentity {
  status: SyncStatus;
  /** True for a pack that is in the mods folder with parts missing; it counts as missing. */
  incomplete?: boolean;
}

/**
 * One collection row. Server mods sync to every joiner; client-side (cosmetic) mods load only on a PC that has them
 * installed and never sync. Rows saved before client mods were allowed have no `scope` and are server mods.
 */
export interface CatalogMod extends ModIdentity {
  scope?: ModScope;
  fileSize?: number;
}

/** A synced server mod (campaign mod list); matches `ModEntrySchema`. */
export interface ServerModEntry extends ModIdentity {
  fileSize?: number;
}

/**
 * Tauri command names (all camelCase args).
 * Library: mods_list() -> LibraryMod[]; mods_dir() -> string (Kyber's mods folder); mods_remove(paths) deletes mod
 *          files inside the mods folder; mods_import(source) copies .fbmod/.fbcollection files, and the mods inside
 *          .zip/.rar archives, from a file or folder into the mods folder -> LibraryMod[];
 *          mods_pick_import() -> file paths | null (native multi-file dialog for mods and archives).
 * Collections: catalogs_load() -> ModCatalog[]; catalogs_save(catalogs) writes app-local mod-catalogs.json.
 * Launch:  launch_match / kyber_join_server take the server mod list and write a raw-mods file themselves.
 */
export const MOD_COMMANDS = [
  "mods_list",
  "mods_dir",
  "mods_remove",
  "mods_import",
  "mods_pick_import",
  "catalogs_load",
  "catalogs_save",
] as const;
