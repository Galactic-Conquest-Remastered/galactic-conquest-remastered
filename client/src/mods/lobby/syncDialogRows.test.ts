// Sync mods dialog rows: order, labels, and which rows offer Download.
import { describe, expect, it } from "vitest";
import type { ServerModEntry, SyncState } from "../types.js";
import { syncDialogRows } from "./syncDialogRows.js";

// A server mod with ids and a 2 MB file.
function mod(name: string): ServerModEntry {
  return { name, version: "1", nexusModId: 1, nexusFileId: 1, fileSize: 2 * 1024 * 1024 };
}

describe("syncDialogRows", () => {
  it("puts missing and failed first, then downloading, then installed", () => {
    const states: SyncState[] = [
      { name: "A", version: "1", status: "synced" },
      { name: "B", version: "1", status: "downloading", progress: 0.5 },
      { name: "C", version: "1", status: "failed", error: "Nope" },
    ];
    const rows = syncDialogRows([mod("A"), mod("B"), mod("C"), mod("D")], states);
    expect(rows.map((r) => [r.mod.name, r.statusLabel, r.canDownload])).toEqual([
      ["C", "Nope", true],
      ["D", "2.0 MB", true],
      ["B", "50%", false],
      ["A", "Installed", false],
    ]);
  });
});
