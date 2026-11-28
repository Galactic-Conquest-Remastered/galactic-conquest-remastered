// Mod checks from the 2026-11-25 review: the decided behavior, so they fail until the fixes land.
import { describe, expect, it } from "vitest";
import { Result } from "true-myth";
import { ModCatalogStore } from "./catalog/ModCatalogStore.js";
import { ModSyncLobbyViewMapper } from "./lobby/ModSyncLobbyViewMapper.js";
import { ModSyncCoordinator, type ModSyncReport } from "./ModSyncCoordinator.js";
import { FakeModLibrary } from "./ports/ModLibraryPort.js";
import { FakeNexus } from "./ports/NexusPort.js";
import type { NexusModDetail, ServerModEntry } from "./types.js";

/** Lets queued promise chains run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

describe("review: mod sync progress", () => {
  it("never shows 100% while a mod of unknown size is still missing", () => {
    const serverMods: ServerModEntry[] = [
      { name: "Sized", version: "1", fileSize: 100, nexusModId: 1, nexusFileId: 1 },
      { name: "Unsized", version: "1", nexusModId: 2, nexusFileId: 2 },
    ];
    const view = ModSyncLobbyViewMapper.instance.build({
      serverMods,
      syncStates: [
        { name: "Sized", version: "1", status: "synced" },
        { name: "Unsized", version: "1", status: "missing" },
      ],
    });
    expect(view.missingCount).toBe(1);
    expect(view.totalPercentLabel, "a missing unsized mod reads as fully synced").not.toBe("100%");
  });
});

describe("review: mod sync coordinator", () => {
  it("stops reporting a download the host removed from the campaign list", async () => {
    const library = new FakeModLibrary([]);
    const nexus = new FakeNexus();
    const coordinator = new ModSyncCoordinator(library, nexus);
    const reports: ModSyncReport[] = [];
    coordinator.setReporter((report) => reports.push(report));
    const x: ServerModEntry = { name: "ModX", version: "1", nexusModId: 7, nexusFileId: 70 };
    const y: ServerModEntry = { name: "ModY", version: "1", nexusModId: 8, nexusFileId: 80 };
    coordinator.setServerMods([x, y]);
    await settle();
    nexus.emitProgress({ modId: 7, fileId: 70, receivedBytes: 5, totalBytes: 10, phase: "downloading" });
    await settle();
    coordinator.setServerMods([y]);
    await settle();
    const last = reports.at(-1);
    expect(last?.status, "a dropped mod's download kept the report on downloading").not.toBe("downloading");
  });
});

describe("review: mod catalog store", () => {
  it("keeps a collection made while startup cleanup is still resolving Nexus links", async () => {
    const store = new ModCatalogStore(null);
    store.create("Linked", [{ name: "B", version: "2.0", link: "https://www.nexusmods.com/starwarsbattlefront22017/mods/9" } as never]);
    const nexus = new FakeNexus();
    let release: (detail: Result<NexusModDetail, Error>) => void = () => {};
    nexus.mod = () => new Promise((resolve) => (release = resolve));
    const cleaning = store.sanitize(nexus);
    await settle();
    store.create("Made meanwhile", []);
    release(Result.err(new Error("offline")));
    await cleaning;
    expect(store.get().map((catalog) => catalog.name), "an edit made during cleanup was thrown away").toContain("Made meanwhile");
  });
});
