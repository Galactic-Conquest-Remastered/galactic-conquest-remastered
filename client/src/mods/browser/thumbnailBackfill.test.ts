// Tests for the thumbnail backfill: only missing thumbnails with a Nexus ID are fetched, once each.
import { describe, expect, it } from "vitest";
import type { LibraryModMeta } from "../catalog/LibraryMetaStore.js";
import { catalogModKey } from "../catalog/ModCatalogStore.js";
import { backfillThumbnails, type ThumbnailMetaRows } from "./thumbnailBackfill.js";

const IMAGE = "https://images.nexusmods.com/x/y.jpg";

function fakeMeta(seed: LibraryModMeta[]): ThumbnailMetaRows & { rows: Map<string, LibraryModMeta> } {
  const rows = new Map(seed.map((row) => [catalogModKey(row), row]));
  return {
    rows,
    get: () => rows,
    record: (mods) => {
      for (const mod of mods) rows.set(catalogModKey(mod), { ...rows.get(catalogModKey(mod)), ...mod });
    },
  };
}

function fakeNexus(pictures: Record<number, string | undefined>) {
  const calls: number[] = [];
  return {
    calls,
    mod: async (modId: number) => {
      calls.push(modId);
      return { isOk: true, value: { modId, name: "m", pictureUrl: pictures[modId] } } as never;
    },
  };
}

describe("backfillThumbnails", () => {
  it("stores the picture for a mod that has an ID but no thumbnail", async () => {
    const meta = fakeMeta([{ name: "A", version: "1", nexusModId: 7 }]);
    const nexus = fakeNexus({ 7: IMAGE });
    await backfillThumbnails(nexus, meta, [{ name: "A", version: "1" }], new Set());
    expect(nexus.calls).toEqual([7]);
    expect(meta.rows.get(catalogModKey({ name: "A", version: "1" }))?.pictureUrl).toBe(IMAGE);
  });

  it("skips mods without a Nexus ID or with a thumbnail already", async () => {
    const meta = fakeMeta([
      { name: "NoId", version: "1" },
      { name: "Has", version: "1", nexusModId: 8, pictureUrl: IMAGE },
    ]);
    const nexus = fakeNexus({});
    await backfillThumbnails(nexus, meta, [{ name: "NoId", version: "1" }, { name: "Has", version: "1" }], new Set());
    expect(nexus.calls).toEqual([]);
  });

  it("uses the Nexus id from the mods folder's index when no row is stored", async () => {
    const meta = fakeMeta([]);
    const nexus = fakeNexus({ 3658: IMAGE });
    await backfillThumbnails(nexus, meta, [{ name: "IOI", version: "7.02", nexusModId: 3658, nexusFileId: 34662 }], new Set());
    expect(nexus.calls).toEqual([3658]);
    expect(meta.rows.get(catalogModKey({ name: "IOI", version: "7.02" }))).toMatchObject({ nexusModId: 3658, nexusFileId: 34662, pictureUrl: IMAGE });
  });

  it("tries each mod only once", async () => {
    const meta = fakeMeta([{ name: "A", version: "1", nexusModId: 7 }]);
    const nexus = fakeNexus({});
    const attempted = new Set<string>();
    await backfillThumbnails(nexus, meta, [{ name: "A", version: "1" }], attempted);
    await backfillThumbnails(nexus, meta, [{ name: "A", version: "1" }], attempted);
    expect(nexus.calls).toEqual([7]);
  });
});
