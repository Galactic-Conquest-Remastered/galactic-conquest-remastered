// ModSyncCoordinator state, manual Nexus downloads followed through progress events, and reporting, with fake ports.
import { describe, expect, it } from "vitest";
import { ModSyncCoordinator, type ModSyncReport } from "./ModSyncCoordinator.js";
import { FakeModLibrary } from "./ports/ModLibraryPort.js";
import { FakeNexus } from "./ports/NexusPort.js";
import type { LibraryMod, NexusDownloadProgress, ServerModEntry } from "./types.js";

// Builds a library mod; the path is derived from the name.
function lib(name: string, version = "1.0"): LibraryMod {
  return { name, version, category: "Gameplay", scope: "server", fileSize: 10, path: `${name}.fbmod` };
}

// A campaign row for ModN at version, with matching Nexus ids.
function src(n: number, version = "1.0"): ServerModEntry {
  return { name: `Mod${n}`, version, nexusModId: n, nexusFileId: n * 10 };
}

// One progress event for ModN's Nexus file.
function event(n: number, phase: NexusDownloadProgress["phase"], extra: Partial<NexusDownloadProgress> = {}): NexusDownloadProgress {
  return { modId: n, fileId: n * 10, receivedBytes: 0, totalBytes: 0, phase, ...extra };
}

/** Lets queued promise chains run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

// Fake ports plus a coordinator that records its reports.
function harness(installed: LibraryMod[] = []) {
  const library = new FakeModLibrary(installed);
  const nexus = new FakeNexus();
  const coordinator = new ModSyncCoordinator(library, nexus);
  const reports: ModSyncReport[] = [];
  coordinator.setReporter((report) => reports.push(report));
  const status = () => coordinator.getStates().map((s) => s.status);
  return { library, nexus, coordinator, reports, status };
}

describe("ModSyncCoordinator", () => {
  it("marks installed mods synced and the rest missing, without downloading anything", async () => {
    const h = harness([lib("Mod1")]);
    await h.coordinator.setServerMods([src(1), src(2)]);
    expect(h.status()).toEqual(["synced", "missing"]);
    expect(h.nexus.downloadCalls).toEqual([]);
    expect(h.nexus.fileOpens).toEqual([]);
    expect(h.reports.at(-1)).toEqual({ synced: 1, total: 2, status: "missing" });
  });

  it("treats a different installed version as missing", async () => {
    const h = harness([lib("Mod1", "0.9")]);
    await h.coordinator.setServerMods([src(1)]);
    expect(h.status()).toEqual(["missing"]);
  });

  it("opens the mod's Nexus file for download by its campaign ids", async () => {
    const h = harness();
    await h.coordinator.setServerMods([src(3)]);
    expect(await h.coordinator.download(src(3))).toBeNull();
    expect(h.nexus.fileOpens).toEqual([{ modId: 3, fileId: 30 }]);
  });

  it("refuses to open a row without both Nexus ids", async () => {
    const h = harness();
    expect(await h.coordinator.download({ name: "X", version: "1", nexusModId: 0, nexusFileId: 5 })).toBe(
      "No Nexus file for this mod",
    );
    expect(h.nexus.fileOpens).toEqual([]);
  });

  it("follows a Nexus download of the file through progress to synced", async () => {
    const h = harness();
    await h.coordinator.setServerMods([src(1), src(2)]);
    h.nexus.emitProgress(event(2, "downloading", { receivedBytes: 25, totalBytes: 100 }));
    await settle();
    expect(h.coordinator.getStates()[1]).toEqual({ name: "Mod2", version: "1.0", status: "downloading", progress: 0.25 });
    expect(h.reports.at(-1)?.status).toBe("downloading");
    h.library.install(lib("Mod2"));
    h.nexus.emitProgress(event(2, "done", { installed: [lib("Mod2")] }));
    await settle();
    expect(h.status()).toEqual(["missing", "synced"]);
    expect(h.reports.at(-1)).toEqual({ synced: 1, total: 2, status: "missing" });
  });

  it("ignores downloads of files that are not in the server list", async () => {
    const h = harness();
    await h.coordinator.setServerMods([src(1)]);
    h.nexus.emitProgress({ modId: 1, fileId: 99, receivedBytes: 1, totalBytes: 2, phase: "downloading" });
    await settle();
    expect(h.status()).toEqual(["missing"]);
  });

  it("shows a failed download with its error until the next download starts", async () => {
    const h = harness();
    await h.coordinator.setServerMods([src(1)]);
    h.nexus.emitProgress(event(1, "failed", { error: "Nexus said no" }));
    await settle();
    expect(h.coordinator.getStates()[0]).toMatchObject({ status: "failed", error: "Nexus said no" });
    expect(h.reports.at(-1)?.status).toBe("failed");
    h.nexus.emitProgress(event(1, "resolving"));
    await settle();
    expect(h.status()).toEqual(["downloading"]);
  });

  it("removes a download that did not hold the mod and fails the row", async () => {
    const h = harness();
    await h.coordinator.setServerMods([src(1)]);
    const wrong = lib("Other");
    h.library.install(wrong);
    h.nexus.emitProgress(event(1, "done", { installed: [wrong] }));
    await settle();
    expect(h.library.removed).toEqual(["Other.fbmod"]);
    expect(h.coordinator.getStates()[0]).toMatchObject({ status: "failed", error: "Mod1 1.0 was not in the downloaded file" });
  });

  it("keeps a download that holds the mod plus extras", async () => {
    const h = harness();
    await h.coordinator.setServerMods([src(1)]);
    h.library.install(lib("Mod1"), lib("Extra"));
    h.nexus.emitProgress(event(1, "done", { installed: [lib("Mod1"), lib("Extra")] }));
    await settle();
    expect(h.library.removed).toEqual([]);
    expect(h.status()).toEqual(["synced"]);
  });

  it("moves every server mod packed in one Nexus file through the same download", async () => {
    const h = harness();
    const patch: ServerModEntry = { name: "Patch", version: "1", nexusModId: 1, nexusFileId: 10 };
    await h.coordinator.setServerMods([src(1), patch]);
    h.nexus.emitProgress(event(1, "downloading", { receivedBytes: 50, totalBytes: 100 }));
    await settle();
    expect(h.coordinator.getStates().map((s) => [s.status, s.progress])).toEqual([
      ["downloading", 0.5],
      ["downloading", 0.5],
    ]);
    h.library.install(lib("Mod1"), lib("Patch", "1"));
    h.nexus.emitProgress(event(1, "done", { installed: [lib("Mod1"), lib("Patch", "1")] }));
    await settle();
    expect(h.library.removed).toEqual([]);
    expect(h.status()).toEqual(["synced", "synced"]);
  });

  it("re-sends an unchanged report only when forced", async () => {
    const h = harness([lib("Mod1")]);
    await h.coordinator.setServerMods([src(1)]);
    await h.coordinator.setServerMods([src(1)]);
    expect(h.reports).toHaveLength(1);
    await h.coordinator.setServerMods([src(1)], true);
    expect(h.reports).toHaveLength(2);
  });

  it("is synced to a list only once every mod is installed", async () => {
    const h = harness([lib("Mod1")]);
    await h.coordinator.setServerMods([src(1), src(2)]);
    expect(h.coordinator.isSyncedTo([src(1), src(2)])).toBe(false);
    h.library.install(lib("Mod2"));
    await h.coordinator.refresh();
    expect(h.coordinator.isSyncedTo([src(1), src(2)])).toBe(true);
  });
});
