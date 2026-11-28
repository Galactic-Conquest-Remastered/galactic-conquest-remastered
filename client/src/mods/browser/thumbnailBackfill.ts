// Fills missing thumbnails for installed mods that have a Nexus ID; each mod is tried once per attempted set.
import type { LibraryModMeta } from "../catalog/LibraryMetaStore.js";
import { catalogModKey } from "../catalog/ModCatalogStore.js";
import type { NexusPort } from "../ports/NexusPort.js";
import { isNexusImage } from "./nexusBanner.js";

/** The slice of the metadata store the backfill reads and writes. */
export type ThumbnailMetaRows = {
  get(): ReadonlyMap<string, LibraryModMeta>;
  record(mods: readonly LibraryModMeta[]): void;
};

/** Asks Nexus for each installed mod with a Nexus id (stored, or from the mods folder's index) but no stored thumbnail, skipping keys already in `attempted`. */
export async function backfillThumbnails(
  nexus: Pick<NexusPort, "mod">,
  meta: ThumbnailMetaRows,
  mods: readonly { name: string; version: string; nexusModId?: number; nexusFileId?: number }[],
  attempted: Set<string>,
): Promise<void> {
  for (const mod of mods) {
    const key = catalogModKey(mod);
    const row = meta.get().get(key);
    const modId = row?.nexusModId ?? mod.nexusModId;
    if (!modId || row?.pictureUrl || attempted.has(key)) continue;
    attempted.add(key);
    const detail = await nexus.mod(modId);
    if (detail.isOk && isNexusImage(detail.value.pictureUrl)) {
      const fileId = row?.nexusFileId ?? mod.nexusFileId;
      meta.record([
        { name: mod.name, version: mod.version, nexusModId: modId, ...(fileId ? { nexusFileId: fileId } : {}), pictureUrl: detail.value.pictureUrl },
      ]);
    }
  }
}
