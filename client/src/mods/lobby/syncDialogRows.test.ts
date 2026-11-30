// Sync mods dialog rows (missing first, Downloaded and Missing parts marks) and the notes an import leaves.
import { describe, expect, it } from "vitest";
import type { LibraryMod, ServerModEntry, SyncState } from "../types.js";
import { importNotes, syncDialogRows } from "./syncDialogRows.js";

const mod = (name: string, version = "1.0"): ServerModEntry => ({ name, version, fileSize: 2 * 1024 * 1024 });
const lib = (name: string, version = "1.0"): LibraryMod => ({ name, version, category: "Gameplay", scope: "server", fileSize: 1, path: `C:/mods/${name}.fbmod` });

// A pack and its two part files, as the library lists them.
function pack(missing: string[] = []): LibraryMod[] {
  const parts = [lib("BF+ Core"), lib("BF+ Maps")];
  return [{ ...lib("Battlefront Plus", "11"), path: "C:/mods/BF+.fbcollection", parts: parts.map((part) => part.path), ...(missing.length ? { missingParts: missing } : {}) }, ...parts];
}

describe("syncDialogRows", () => {
  it("lists missing mods first with their size, then downloaded ones", () => {
    const states: SyncState[] = [
      { name: "A", version: "1.0", status: "synced" },
      { name: "B", version: "1.0", status: "missing" },
    ];
    const rows = syncDialogRows([mod("A"), mod("B"), mod("C")], states);
    expect(rows.map((row) => [row.mod.name, row.downloaded, row.statusLabel])).toEqual([
      ["B", false, "2.0 MB"],
      ["C", false, "2.0 MB"],
      ["A", true, "Downloaded"],
    ]);
  });

  it("marks a pack with parts missing", () => {
    const rows = syncDialogRows([mod("Battlefront Plus", "11")], [{ name: "Battlefront Plus", version: "11", status: "missing", incomplete: true }]);
    expect(rows[0]?.statusLabel).toBe("Missing parts");
    expect(rows[0]?.downloaded).toBe(false);
  });
});

describe("importNotes", () => {
  it("says nothing for a matching mod and explains the rest", () => {
    const notes = importNotes(
      [
        { file: "ioi.zip", mods: [lib("IOI", "7.02")] },
        { file: "old.zip", mods: [lib("Heroes", "1.0")] },
        { file: "skin.fbmod", mods: [lib("Skin")] },
        { file: "bad.rar", error: "The archive is damaged" },
      ],
      [mod("IOI", "7.02"), mod("Heroes", "2.0")],
    );
    expect(notes).toEqual([
      "Heroes 1.0 is a different version. This lobby needs 2.0.",
      "Skin 1.0 is not one of this lobby's mods.",
      "bad.rar: The archive is damaged",
    ]);
  });

  it("says nothing about a complete pack's own parts", () => {
    expect(importNotes([{ file: "bfplus.zip", mods: pack() }], [mod("Battlefront Plus", "11")])).toEqual([]);
  });

  it("names the missing parts of an imported pack", () => {
    expect(importNotes([{ file: "bfplus.zip", mods: pack(["BF+ Heroes.fbmod"]) }], [mod("Battlefront Plus", "11")])).toEqual([
      "Battlefront Plus 11 is missing parts: BF+ Heroes.fbmod.",
    ]);
  });

  it("skips parts of a pack an earlier import brought in", () => {
    const [bfplus, core] = pack();
    expect(importNotes([{ file: "core.fbmod", mods: [core!] }], [mod("Battlefront Plus", "11")], [bfplus!])).toEqual([]);
  });
});
