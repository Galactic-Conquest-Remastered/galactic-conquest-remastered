// Toolbar status text for each Nexus download phase.
import { describe, expect, it } from "vitest";
import type { NexusDownloadProgress } from "../types.js";
import { toolbarDownloadView } from "./nexusToolbarView.js";

// One progress event for mod 7.
function event(phase: NexusDownloadProgress["phase"], extra: Partial<NexusDownloadProgress> = {}): NexusDownloadProgress {
  return { modId: 7, fileId: 70, receivedBytes: 0, totalBytes: 0, phase, ...extra };
}

describe("toolbarDownloadView", () => {
  it("names the mod and shows each phase", () => {
    expect(toolbarDownloadView(event("resolving"), "Heroes")).toEqual({ name: "Heroes", progress: 0, label: "Starting", tone: "busy" });
    expect(toolbarDownloadView(event("downloading", { receivedBytes: 42, totalBytes: 100 }), "Heroes")).toMatchObject({
      progress: 0.42,
      label: "42%",
    });
    expect(toolbarDownloadView(event("extracting"), "Heroes").label).toBe("Installing");
    expect(toolbarDownloadView(event("failed", { error: "Disk full" }), "Heroes")).toMatchObject({ label: "Disk full", tone: "failed" });
  });

  it("prefers the installed mod's name and falls back before the lookup answers", () => {
    const done = event("done", { installed: [{ name: "IOI", version: "1", category: "", scope: "server", fileSize: 1, path: "x" }] });
    expect(toolbarDownloadView(done, "Nexus name")).toMatchObject({ name: "IOI", label: "Installed", tone: "done" });
    expect(toolbarDownloadView(event("resolving")).name).toBe("Nexus download");
  });
});
