// Host-side edits of the campaign mod list: apply a collection, remove, reorder.
import type { IsCosmeticMod } from "./catalog/catalogEntries.js";
import { catalogModKey, campaignMods, type ModCatalog } from "./catalog/ModCatalogStore.js";
import { ModSettingsViewMapper, type ModSettingsEntry } from "./settings/ModSettingsViewMapper.js";
import type { ServerModEntry } from "./types.js";

export type HostModsDeps = {
  /** Current campaign mod list (live G or the lobby draft). */
  getMods: () => readonly ServerModEntry[];
  /** Writes the list: the setMods move in the lobby, the draft before the server exists. */
  setMods: (mods: ServerModEntry[]) => void;
  /** True when the host may edit now (local hosting and lobby phase). */
  canEdit: () => boolean;
  /** True when this PC's copy of the mod is cosmetic (local scope); those never sync. */
  isCosmetic?: IsCosmeticMod;
};

/** Applies host mod edits through one place so the lock rule cannot be skipped. */
export class HostModsController {
  constructor(private readonly deps: HostModsDeps) {}

  /** Replaces the campaign list with a copy of a collection's mods (null clears it); singleplayer keeps unlinked mods. Returns false when locked. */
  applyCatalog(catalog: ModCatalog | null, singleplayer = false): boolean {
    if (!this.deps.canEdit()) return false;
    this.deps.setMods(campaignMods(catalog?.mods ?? [], this.deps.isCosmetic, singleplayer).map(campaignRow));
    return true;
  }

  /** Drops one mod by name and version. Returns false when locked. */
  remove(key: string): boolean {
    if (!this.deps.canEdit()) return false;
    this.deps.setMods(this.deps.getMods().filter((m) => catalogModKey(m) !== key));
    return true;
  }

  /** Moves one mod to a new index in the load order. Returns false when locked. */
  reorder(fromIndex: number, toIndex: number): boolean {
    if (!this.deps.canEdit()) return false;
    return this.replace(ModSettingsViewMapper.instance.moveMod(this.deps.getMods(), fromIndex, toIndex));
  }

  /** Applies an edited list: local-scope rows never join the campaign and UI-only fields are stripped. Returns false when locked. */
  replace(next: readonly ModSettingsEntry[]): boolean {
    if (!this.deps.canEdit()) return false;
    this.deps.setMods(next.filter((entry) => entry.scope !== "local").map(campaignRow));
    return true;
  }
}

// Campaign row: Nexus ids when the mod has them, no page URL, no UI scope.
function campaignRow(entry: ServerModEntry): ServerModEntry {
  return {
    name: entry.name,
    version: entry.version,
    ...(entry.nexusModId !== undefined ? { nexusModId: entry.nexusModId } : {}),
    ...(entry.nexusFileId !== undefined ? { nexusFileId: entry.nexusFileId } : {}),
    ...(entry.fileSize !== undefined ? { fileSize: entry.fileSize } : {}),
    ...(entry.pictureUrl ? { pictureUrl: entry.pictureUrl } : {}),
  };
}
