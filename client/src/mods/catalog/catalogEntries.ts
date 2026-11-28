// Collection / campaign rows: name, version, scope, Nexus ids. No page URL is stored.
import { isNexusImage } from "../browser/nexusBanner.js";
import type { NexusPort } from "../ports/NexusPort.js";
import type { CatalogMod, LibraryMod, NexusModDetail, ServerModEntry } from "../types.js";

export type NexusSource = { modId: number; fileId: number };

export type DownloadEntries = {
  /** Server and client-side mods ready to add to a collection. */
  entries: CatalogMod[];
};

const PAGE_HOSTS = new Set(["www.nexusmods.com", "nexusmods.com"]);
const GAME_DOMAIN = "starwarsbattlefront22017";

/** True when this PC's copy of a mod is cosmetic (local scope); those never sync. */
export type IsCosmeticMod = (mod: { name: string; version: string }) => boolean;

/** Cosmetic check against the installed library; nothing is cosmetic before the first scan. */
export function cosmeticCheck(installed: readonly LibraryMod[] | null): IsCosmeticMod {
  if (!installed) return () => false;
  const local = new Set(installed.filter((lib) => lib.scope === "local").map((lib) => `${lib.name}\0${lib.version}`));
  return (mod) => local.has(`${mod.name}\0${mod.version}`);
}

/** True when both Nexus ids are finite positive integers. */
export function hasNexusIds<T extends { nexusModId?: number; nexusFileId?: number }>(
  mod: T,
): mod is T & { nexusModId: number; nexusFileId: number } {
  return isPositiveId(mod.nexusModId) && isPositiveId(mod.nexusFileId);
}

/** Canonical Nexus page of a Battlefront II mod. */
export function nexusModPage(modId: number): string {
  return `https://www.nexusmods.com/${GAME_DOMAIN}/mods/${modId}`;
}

/** Mod id from an allowlisted Battlefront II Nexus page; undefined for anything else. */
export function parseNexusModId(link: string): number | undefined {
  try {
    const url = new URL(link.trim());
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || url.port !== "") {
      return undefined;
    }
    if (!PAGE_HOSTS.has(url.hostname.toLowerCase())) return undefined;
    const parts = url.pathname.split("/").filter(Boolean);
    if (parts.length !== 3) return undefined;
    const [game, mods, id] = parts;
    if (!game || game.toLowerCase() !== GAME_DOMAIN || mods !== "mods" || !/^\d+$/.test(id ?? "")) {
      return undefined;
    }
    const modId = Number(id);
    return modId > 0 ? modId : undefined;
  } catch {
    return undefined;
  }
}

/** Collection rows for every mod a download installed: server mods and client-side mods alike. */
export function entriesFromDownload(
  source: NexusSource,
  installed: readonly LibraryMod[],
  pictureUrl?: string,
): DownloadEntries {
  return { entries: installed.map((mod) => entryFrom(mod, source, pictureUrl)) };
}

/** Nexus ids already stored for an installed mod (download meta). */
export type LibraryNexusHint = {
  pictureUrl?: string;
  nexusModId?: number;
  nexusFileId?: number;
};

/**
 * Collection rows for installed mods. Client-side (cosmetic) mods never sync, so they need no Nexus file. Server mods
 * take stored Nexus ids, else a header page that maps to a file of this version; without either they are still added,
 * with no ids, and stay out of synced lists until they get a Nexus link (counted in `unlinked`).
 */
export async function entriesFromLibrary(
  mods: readonly LibraryMod[],
  nexus: NexusPort,
  hints: ReadonlyMap<string, LibraryNexusHint> = new Map(),
): Promise<{ entries: CatalogMod[]; unlinked: number }> {
  const entries: CatalogMod[] = [];
  let unlinked = 0;
  for (const mod of mods) {
    const hint = withFolderIds(hints.get(identityKey(mod)), mod);
    if (mod.scope === "local") {
      entries.push(clientEntry(mod, hint));
      continue;
    }
    const stored = entryFromHint(mod, hint);
    if (stored) {
      entries.push(stored);
      continue;
    }
    const modId = isPositiveId(hint?.nexusModId) ? hint.nexusModId : mod.link ? parseNexusModId(mod.link) : undefined;
    const lookup = { name: mod.name, version: mod.version, fileSize: mod.fileSize, pictureUrl: hint?.pictureUrl };
    const entry = modId ? await entryForVersion(nexus, { ...lookup, modId }) : null;
    if (entry) {
      entries.push({ ...entry, scope: "server" });
    } else {
      entries.push(unlinkedEntry(mod, hint));
      unlinked += 1;
    }
  }
  return { entries, unlinked };
}

// A server row with no Nexus file yet: identity, size, and any thumbnail already known.
function unlinkedEntry(mod: LibraryMod, hint?: LibraryNexusHint): CatalogMod {
  return {
    name: mod.name,
    version: mod.version,
    scope: "server",
    fileSize: mod.fileSize,
    ...(hint?.pictureUrl && isNexusImage(hint.pictureUrl) ? { pictureUrl: hint.pictureUrl } : {}),
  };
}

// A client-side row: identity and size, plus any Nexus ids and thumbnail already known.
function clientEntry(mod: LibraryMod, hint?: LibraryNexusHint): CatalogMod {
  return {
    name: mod.name,
    version: mod.version,
    scope: "local",
    fileSize: mod.fileSize,
    ...(hint && isPositiveId(hint.nexusModId) ? { nexusModId: hint.nexusModId } : {}),
    ...(hint && isPositiveId(hint.nexusFileId) ? { nexusFileId: hint.nexusFileId } : {}),
    ...(hint?.pictureUrl && isNexusImage(hint.pictureUrl) ? { pictureUrl: hint.pictureUrl } : {}),
  };
}

/** Drops malformed rows from a saved collection; fills file ids from Nexus when an old page URL is present. */
export async function sanitizeCatalogMods(
  mods: readonly unknown[],
  nexus: NexusPort,
): Promise<CatalogMod[]> {
  const out: CatalogMod[] = [];
  for (const raw of mods) {
    const parsed = catalogRowFromUnknown(raw);
    if (parsed.ready) {
      out.push(parsed.ready);
      continue;
    }
    if (!parsed.lookup) continue;
    const { modId: _modId, ...unlinked } = parsed.lookup;
    out.push((await entryForVersion(nexus, parsed.lookup)) ?? { ...unlinked, scope: "server" });
  }
  return out;
}

/** Error if this file is not on the Battlefront II mod or the version does not match. */
export function nexusFileMismatch(detail: NexusModDetail, fileId: number, version: string): string | null {
  const file = detail.files.find((item) => item.fileId === fileId);
  if (!file) return "That file does not belong to this Battlefront II mod.";
  if (file.version.trim() !== version.trim()) return "That Nexus file is a different version.";
  return null;
}

// Positive integer id (Nexus mod/file ids are never zero).
function isPositiveId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

// Name + version key; same as catalogModKey, kept here to avoid a store import cycle.
function identityKey(mod: { name: string; version: string }): string {
  return `${mod.name}\0${mod.version}`;
}

// The stored hint, with Nexus ids from the mods folder's download index filling any that are missing.
function withFolderIds(hint: LibraryNexusHint | undefined, mod: LibraryMod): LibraryNexusHint | undefined {
  if (hint && hasNexusIds(hint)) return hint;
  if (!isPositiveId(mod.nexusModId)) return hint;
  return {
    ...hint,
    nexusModId: mod.nexusModId,
    ...(isPositiveId(mod.nexusFileId) ? { nexusFileId: mod.nexusFileId } : {}),
  };
}

// Server collection row from download meta when both Nexus ids are already stored.
function entryFromHint(mod: LibraryMod, hint?: LibraryNexusHint): CatalogMod | null {
  if (!hint || !hasNexusIds(hint)) return null;
  return {
    name: mod.name,
    version: mod.version,
    scope: "server",
    nexusModId: hint.nexusModId,
    nexusFileId: hint.nexusFileId,
    fileSize: mod.fileSize,
    ...(isNexusImage(hint.pictureUrl) ? { pictureUrl: hint.pictureUrl } : {}),
  };
}

// Builds the collection row for one downloaded mod (server or client-side); no page URL is stored.
function entryFrom(mod: LibraryMod, source: NexusSource, pictureUrl?: string): CatalogMod {
  return {
    name: mod.name,
    version: mod.version,
    scope: mod.scope,
    nexusModId: source.modId,
    nexusFileId: source.fileId,
    fileSize: mod.fileSize,
    ...(isNexusImage(pictureUrl) ? { pictureUrl } : {}),
  };
}

type VersionLookup = {
  name: string;
  version: string;
  modId: number;
  pictureUrl?: string;
  fileSize?: number;
};

// Ready row, or a page URL that still needs a file id, or drop. Client rows and server rows without ids are ready.
function catalogRowFromUnknown(raw: unknown): { ready?: CatalogMod; lookup?: VersionLookup } {
  if (typeof raw !== "object" || raw === null) return {};
  const v = raw as Record<string, unknown>;
  if (typeof v.name !== "string" || v.name.length === 0) return {};
  if (typeof v.version !== "string" || v.version.length === 0) return {};
  const extras = extrasFrom(v);
  if (v.scope === "local") {
    return {
      ready: {
        name: v.name,
        version: v.version,
        scope: "local",
        ...(isPositiveId(v.nexusModId) ? { nexusModId: v.nexusModId } : {}),
        ...(isPositiveId(v.nexusFileId) ? { nexusFileId: v.nexusFileId } : {}),
        ...extras,
      },
    };
  }
  if (isPositiveId(v.nexusModId) && isPositiveId(v.nexusFileId)) {
    return {
      ready: {
        name: v.name,
        version: v.version,
        ...(v.scope === "server" ? { scope: "server" as const } : {}),
        nexusModId: v.nexusModId,
        nexusFileId: v.nexusFileId,
        ...extras,
      },
    };
  }
  const modId = typeof v.link === "string" ? parseNexusModId(v.link) : undefined;
  if (!modId) return { ready: { name: v.name, version: v.version, scope: "server", ...extras } };
  return { lookup: { name: v.name, version: v.version, modId, ...extras } };
}

// Optional thumbnail and size from a saved row.
function extrasFrom(v: Record<string, unknown>): { pictureUrl?: string; fileSize?: number } {
  const pictureUrl = typeof v.pictureUrl === "string" && isNexusImage(v.pictureUrl) ? v.pictureUrl : undefined;
  const fileSize = typeof v.fileSize === "number" && Number.isFinite(v.fileSize) && v.fileSize >= 0 ? v.fileSize : undefined;
  return { ...(pictureUrl ? { pictureUrl } : {}), ...(fileSize !== undefined ? { fileSize } : {}) };
}

// Asks Nexus which file on this Battlefront II mod matches the version.
async function entryForVersion(nexus: NexusPort, lookup: VersionLookup): Promise<ServerModEntry | null> {
  const detail = await nexus.mod(lookup.modId);
  if (detail.isErr) return null;
  const file = detail.value.files.find((item) => item.version.trim() === lookup.version.trim());
  if (!file) return null;
  const pictureUrl = isNexusImage(lookup.pictureUrl)
    ? lookup.pictureUrl
    : isNexusImage(detail.value.pictureUrl)
      ? detail.value.pictureUrl
      : undefined;
  return {
    name: lookup.name,
    version: lookup.version,
    nexusModId: lookup.modId,
    nexusFileId: file.fileId,
    ...(pictureUrl ? { pictureUrl } : {}),
    ...(lookup.fileSize !== undefined ? { fileSize: lookup.fileSize } : {}),
  };
}


