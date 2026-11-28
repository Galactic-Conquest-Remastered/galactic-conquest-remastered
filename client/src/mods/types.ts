// Shared contract for Nexus mod browsing, the local mod library, and lobby mod sync.

/** Frosty header categories Kyber treats as server-side (lowercased). */
export const SERVER_SIDE_CATEGORIES = ["gameplay", "maps", "map"] as const;

/** Name + version identify a mod, as in Kyber. */
export interface ModIdentity {
  name: string;
  version: string;
}

/** server = must match the host; local = cosmetic, never synced. */
export type ModScope = "server" | "local";

/** A mod found in the local mods folder (read from its .fbmod header). */
export interface LibraryMod extends ModIdentity {
  /** Raw Frosty header category. */
  category: string;
  scope: ModScope;
  /** Nexus page URL from the header (format v5+). */
  link?: string;
  /** Bytes on disk; a pack counts its installed parts too. */
  fileSize: number;
  /** Absolute path of the .fbmod or .fbcollection. */
  path: string;
  /** Nexus mod id from the mods folder's download index (mods this app downloaded). */
  nexusModId?: number;
  /** Nexus file id from the same index. */
  nexusFileId?: number;
  /** A collection's installed member files (absolute paths); absent for a single mod. */
  parts?: string[];
}

/** Emitted by the shell as "mods-import-progress" while an import from this PC copies a file in. */
export interface ImportProgress {
  /** Name of the mod file or archive being copied in. */
  file: string;
  writtenBytes: number;
  /** Expected bytes; 0 when unknown (RAR archives). */
  totalBytes: number;
}

/** Per-mod sync state shown in the lobby. */
export type SyncStatus = "synced" | "missing" | "downloading" | "failed";

export interface SyncState extends ModIdentity {
  status: SyncStatus;
  /** 0..1 while downloading. */
  progress?: number;
  error?: string;
}

/**
 * One collection row. Server mods carry Nexus ids and sync to every joiner; client-side (cosmetic) mods load only
 * on a PC that has them installed and never sync. Rows saved before client mods were allowed have no `scope`
 * and are server mods.
 */
export interface CatalogMod extends ModIdentity {
  scope?: ModScope;
  nexusModId?: number;
  nexusFileId?: number;
  /** Nexus thumbnail (https nexusmods.com only), shown in lists. */
  pictureUrl?: string;
  fileSize?: number;
}

/** A synced server mod (campaign mod list); matches `ModEntrySchema`. No page URL is stored. */
export interface ServerModEntry extends ModIdentity {
  /** Absent for a mod without a Nexus link, which only a singleplayer campaign lists. */
  nexusModId?: number;
  nexusFileId?: number;
  /** Nexus thumbnail (https nexusmods.com only), shown in lists. */
  pictureUrl?: string;
  fileSize?: number;
}

export type NexusSort =
  | "endorsements"
  | "trending"
  | "downloads"
  | "published"
  | "lastUpdated";

/** Nexus browse category; `hint` marks likely server-side mods. */
export interface NexusCategory {
  id: number;
  name: string;
  likelyServerSide: boolean;
}

export interface NexusModSummary {
  modId: number;
  name: string;
  author: string;
  summary: string;
  pictureUrl?: string;
  endorsements: number;
  downloads: number;
  category: string;
  likelyServerSide: boolean;
  version: string;
  updatedAt: string;
}

export interface NexusFile {
  fileId: number;
  name: string;
  version: string;
  kind: "main" | "optional" | "misc" | "archived";
  sizeBytes: number;
  /** Plain-text description (HTML stripped). */
  description: string;
}

export interface NexusModDetail extends NexusModSummary {
  /** Plain-text description (HTML stripped). */
  description: string;
  files: NexusFile[];
}

export interface NexusSearchQuery {
  text?: string;
  categoryId?: number;
  sort: NexusSort;
  offset: number;
  perPage: number;
}

export interface NexusSearchPage {
  total: number;
  mods: NexusModSummary[];
}

/** Account state; downloads work for free and Premium accounts. */
export interface NexusAccount {
  /** Nexus user name; null when signed in through the Nexus window without an API key. */
  name: string | null;
  isPremium: boolean;
}

/** Emitted by the shell as "nexus-download-progress". */
export interface NexusDownloadProgress {
  modId: number;
  fileId: number;
  receivedBytes: number;
  totalBytes: number;
  phase: "resolving" | "downloading" | "extracting" | "done" | "failed";
  error?: string;
  /** Mods read from the extracted archive. */
  installed?: LibraryMod[];
}

/**
 * Tauri command names (all camelCase args).
 * Library: mods_list() -> LibraryMod[]; mods_dir() -> string; mods_remove(paths) deletes mod files inside the mods folder;
 *          mods_import(source) copies .fbmod/.fbcollection files, and the mods inside .zip/.rar archives, from a file or
 *          folder into the mods folder -> LibraryMod[] (nexusModId read off a Nexus archive name when it matches).
 *          mods_pick_import() -> file paths | null (native multi-file dialog for mods and archives).
 * Collections: catalogs_load() -> ModCatalog[]; catalogs_save(catalogs) writes app-local mod-catalogs.json.
 * Library meta: library_meta_load() -> {name, version, pictureUrl?, nexusModId?, nexusFileId?}[];
 *          library_meta_save(rows) writes mod-library-meta.json in the app's own mods folder.
 * Nexus:   nexus_status() -> NexusAccount | null; nexus_set_api_key(key) (optional, Premium); nexus_sign_in() (opens the
 *          Nexus window on its sign-in page, resolves with NexusAccount once signed in); nexus_sign_out();
 *          nexus_browser_open(url?, closeOnDownload?) shows the in-app Nexus window (app toolbar over the Nexus page),
 *          whose Mod Manager and manual downloads install here; with closeOnDownload a files-tab url's file closes it
 *          once that file's download starts; nexus_browser_history(forward) moves its page back or forward;
 *          event "nexus-account-changed" when its sign-in state flips; nexus_search(query) -> NexusSearchPage;
 *          nexus_categories() -> NexusCategory[]; nexus_mod(modId) -> NexusModDetail;
 *          nexus_download(modId, fileId, version?) -> LibraryMod[] (verifies the file belongs to that Battlefront II mod);
 *          nexus_resolve_link(link, version) -> { modId, fileId } | null (header-page helper, not lobby sync).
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
  "library_meta_load",
  "library_meta_save",
  "nexus_status",
  "nexus_set_api_key",
  "nexus_sign_in",
  "nexus_sign_out",
  "nexus_browser_open",
  "nexus_browser_history",
  "nexus_categories",
  "nexus_search",
  "nexus_mod",
  "nexus_download",
  "nexus_resolve_link",
] as const;
