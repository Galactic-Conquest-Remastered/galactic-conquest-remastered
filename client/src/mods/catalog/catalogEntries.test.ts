// Collection rows from installed mods carry name, version, scope and size only.
import { describe, expect, it } from "vitest";
import type { LibraryMod } from "../types.js";
import { cosmeticCheck, entriesFromLibrary } from "./catalogEntries.js";

function lib(name: string, scope: "server" | "local", link?: string): LibraryMod {
  return { name, version: "1.0", category: "x", scope, link, fileSize: 100, path: `C:/mods/${name}.fbmod` };
}

describe("entriesFromLibrary", () => {
  it("adds server and cosmetic mods with their scope and size, and never the header link", () => {
    const out = entriesFromLibrary([lib("A", "server", "https://www.nexusmods.com/starwarsbattlefront22017/mods/7"), lib("Skin", "local")]);
    expect(out).toEqual([
      { name: "A", version: "1.0", scope: "server", fileSize: 100 },
      { name: "Skin", version: "1.0", scope: "local", fileSize: 100 },
    ]);
  });
});

describe("cosmeticCheck", () => {
  it("knows this PC's local mods and nothing before the first scan", () => {
    expect(cosmeticCheck(null)({ name: "Skin", version: "1.0" })).toBe(false);
    const check = cosmeticCheck([lib("A", "server"), lib("Skin", "local")]);
    expect(check({ name: "Skin", version: "1.0" })).toBe(true);
    expect(check({ name: "A", version: "1.0" })).toBe(false);
  });
});
