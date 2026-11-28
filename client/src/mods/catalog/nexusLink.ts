// Turns a pasted Nexus Mods link into the Nexus file of one installed mod, checked against Nexus's public mod data.
import { isNexusImage } from "../browser/nexusBanner.js";
import type { NexusPort } from "../ports/NexusPort.js";
import type { NexusFile } from "../types.js";
import { ModLibraryMetaStore } from "./LibraryMetaStore.js";
import { ModCatalogStore } from "./ModCatalogStore.js";

const PAGE_HOSTS = new Set(["www.nexusmods.com", "nexusmods.com"]);
const GAME_DOMAIN = "starwarsbattlefront22017";

/** A Battlefront II mod page link, with the file it points at when the link names one. */
export type ParsedNexusLink = { modId: number; fileId?: number };

/** What a link check found: the file, several files of that version to choose from, or why it failed. */
export type NexusLinkOutcome =
  | { kind: "linked"; modId: number; fileId: number; pictureUrl?: string }
  | { kind: "choose"; modId: number; files: NexusFile[]; pictureUrl?: string }
  | { kind: "error"; message: string };

/** Parses `nexusmods.com/[games/]starwarsbattlefront22017/mods/<id>[...][?file_id=<fid>]`; undefined otherwise. */
export function parseNexusLink(text: string): ParsedNexusLink | undefined {
  let url: URL;
  try {
    url = new URL(text.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return undefined;
  if (!PAGE_HOSTS.has(url.hostname.toLowerCase())) return undefined;
  const parts = url.pathname.split("/").filter(Boolean);
  const at = parts.indexOf("mods");
  if (at < 1 || parts[at - 1]?.toLowerCase() !== GAME_DOMAIN) return undefined;
  if (at === 2 && parts[0]?.toLowerCase() !== "games") return undefined;
  if (at > 2) return undefined;
  const modId = positiveId(parts[at + 1]);
  if (!modId) return undefined;
  const fileId = positiveId(url.searchParams.get("file_id") ?? undefined);
  return fileId ? { modId, fileId } : { modId };
}

/** Checks a link against the mod's Nexus file list: the named file must be this version, else one file of it. */
export async function checkNexusLink(
  nexus: NexusPort,
  link: string,
  mod: { name: string; version: string },
): Promise<NexusLinkOutcome> {
  const parsed = parseNexusLink(link);
  if (!parsed) return { kind: "error", message: "That is not a Battlefront II mod link on Nexus Mods." };
  const detail = await nexus.mod(parsed.modId);
  if (detail.isErr) return { kind: "error", message: detail.error.message };
  const pictureUrl = isNexusImage(detail.value.pictureUrl) ? detail.value.pictureUrl : undefined;
  const version = mod.version.trim();
  if (parsed.fileId) {
    const file = detail.value.files.find((item) => item.fileId === parsed.fileId);
    if (!file) return { kind: "error", message: "That file is not on this Nexus mod." };
    if (file.version.trim() !== version) {
      return { kind: "error", message: `That Nexus file is version ${file.version.trim() || "unknown"}, not ${version}.` };
    }
    return { kind: "linked", modId: parsed.modId, fileId: file.fileId, ...(pictureUrl ? { pictureUrl } : {}) };
  }
  const matches = detail.value.files.filter((item) => item.version.trim() === version);
  if (matches.length === 0) return { kind: "error", message: `That Nexus mod has no file of version ${version}.` };
  if (matches.length === 1) {
    return { kind: "linked", modId: parsed.modId, fileId: matches[0]!.fileId, ...(pictureUrl ? { pictureUrl } : {}) };
  }
  return { kind: "choose", modId: parsed.modId, files: matches, ...(pictureUrl ? { pictureUrl } : {}) };
}

/** Saves a checked link on the installed mod and on every collection row of it that had no Nexus file. */
export function applyNexusLink(
  mod: { name: string; version: string },
  link: { modId: number; fileId: number; pictureUrl?: string },
): void {
  const ids = {
    name: mod.name,
    version: mod.version,
    nexusModId: link.modId,
    nexusFileId: link.fileId,
    ...(link.pictureUrl ? { pictureUrl: link.pictureUrl } : {}),
  };
  ModLibraryMetaStore.instance.record([ids]);
  ModCatalogStore.instance.linkMod(ids);
}

// Positive integer id from text, or undefined.
function positiveId(text: string | undefined): number | undefined {
  if (!text || !/^\d+$/.test(text)) return undefined;
  const id = Number(text);
  return Number.isSafeInteger(id) && id > 0 ? id : undefined;
}
