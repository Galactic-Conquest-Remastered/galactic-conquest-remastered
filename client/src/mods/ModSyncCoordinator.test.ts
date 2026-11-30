// ModSyncCoordinator: a server mod is synced once the library has its name and version, however it got there.
import { describe, expect, it } from "vitest";
import { ModSyncCoordinator, type ModSyncReport } from "./ModSyncCoordinator.js";
import { FakeModLibrary } from "./ports/ModLibraryPort.js";
import type { LibraryMod, ServerModEntry } from "./types.js";

// A server list row.
function src(n: number): ServerModEntry {
  return { name: `Mod${n}`, version: "1.0", fileSize: 1024 };
}

// An installed mod.
function lib(name: string, version = "1.0"): LibraryMod {
  return { name, version, category: "Gameplay", scope: "server", fileSize: 1024, path: `C:/mods/${name}.fbmod` };
}

// Coordinator over a fake library, collecting its reports.
function harness(installed: LibraryMod[]) {
  const library = new FakeModLibrary(installed);
  const coordinator = new ModSyncCoordinator(library);
  const reports: ModSyncReport[] = [];
  coordinator.setReporter((report) => reports.push(report));
  const status = () => coordinator.getStates().map((s) => s.status);
  return { library, coordinator, reports, status };
}

describe("ModSyncCoordinator", () => {
  it("marks installed mods synced and the rest missing", async () => {
    const h = harness([lib("Mod1")]);
    await h.coordinator.setServerMods([src(1), src(2)]);
    expect(h.status()).toEqual(["synced", "missing"]);
    expect(h.reports.at(-1)).toEqual({ synced: 1, total: 2, status: "missing" });
  });

  it("turns a mod synced after an import and reports everything synced", async () => {
    const h = harness([lib("Mod1")]);
    await h.coordinator.setServerMods([src(1), src(2)]);
    h.library.install(lib("Mod2"));
    await h.coordinator.refresh();
    expect(h.status()).toEqual(["synced", "synced"]);
    expect(h.coordinator.isSyncedTo([src(1), src(2)])).toBe(true);
    expect(h.reports.at(-1)).toEqual({ synced: 2, total: 2, status: "synced" });
  });

  it("counts a pack with missing parts as missing, and synced once the parts are there", async () => {
    const pack: LibraryMod = { ...lib("Mod1"), path: "C:/mods/Mod1.fbcollection", missingParts: ["part2.fbmod"] };
    const h = harness([pack]);
    await h.coordinator.setServerMods([src(1)]);
    expect(h.coordinator.getStates()).toEqual([{ name: "Mod1", version: "1.0", status: "missing", incomplete: true }]);
    expect(h.reports.at(-1)?.status).toBe("missing");
    h.library.mods = [{ ...pack, missingParts: undefined }];
    await h.coordinator.refresh();
    expect(h.status()).toEqual(["synced"]);
  });

  it("does not count another version of a server mod", async () => {
    const h = harness([lib("Mod1", "0.9")]);
    await h.coordinator.setServerMods([src(1)]);
    expect(h.status()).toEqual(["missing"]);
  });

  it("re-sends an unchanged report only when forced", async () => {
    const h = harness([]);
    await h.coordinator.setServerMods([src(1)]);
    await h.coordinator.setServerMods([src(1)]);
    expect(h.reports).toHaveLength(1);
    await h.coordinator.setServerMods([src(1)], true);
    expect(h.reports).toHaveLength(2);
  });

  it("stops reporting once disposed", async () => {
    const h = harness([]);
    h.coordinator.dispose();
    await h.coordinator.setServerMods([src(1)]);
    expect(h.reports).toEqual([]);
  });
});
