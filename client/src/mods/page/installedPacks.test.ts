// Tests pack grouping and pack deletion for the Mods page installed list.
import { describe, expect, it } from "vitest";
import type { LibraryMod } from "../types.js";
import { deletionPaths, packParts, topLevelMods } from "./installedPacks.js";

// Library row at `path`, optionally a pack listing `parts`.
function mod(path: string, parts?: string[]): LibraryMod {
  return { name: path, version: "1", category: "Gameplay", scope: "server", fileSize: 1, path, ...(parts ? { parts } : {}) };
}

const shared = mod("C:\\mods\\shared.fbmod");
const a = mod("C:\\mods\\a.fbmod");
const solo = mod("C:\\mods\\solo.fbmod");
const packA = mod("C:\\mods\\A.fbcollection", ["C:\\mods\\a.fbmod", "C:/MODS/Shared.fbmod"]);
const packB = mod("C:\\mods\\B.fbcollection", ["C:\\mods\\shared.fbmod"]);
const all = [packA, packB, a, shared, solo];

describe("installedPacks", () => {
  it("hides every pack's parts from the top level, matching paths case- and slash-insensitively", () => {
    expect(topLevelMods(all)).toEqual([packA, packB, solo]);
  });

  it("lists a pack's installed parts in manifest order", () => {
    expect(packParts(packA, all)).toEqual([a, shared]);
    expect(packParts(solo, all)).toEqual([]);
  });

  it("deletes a pack's parts except those another kept pack still lists", () => {
    expect(deletionPaths([packA.path], all)).toEqual([packA.path, a.path]);
    expect(deletionPaths([packA.path, packB.path], all)).toEqual([packA.path, packB.path, a.path, shared.path]);
    expect(deletionPaths([solo.path], all)).toEqual([solo.path]);
  });
});
