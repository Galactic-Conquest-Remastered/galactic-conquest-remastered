// Catalog rows keep Nexus ids, never a page URL; library import and sanitizer drop unsyncable mods.
import { describe, expect, it } from "vitest";
import { FakeNexus } from "../ports/NexusPort.js";
import type { LibraryMod, NexusModDetail } from "../types.js";
import {
  entriesFromDownload,
  entriesFromLibrary,
  parseNexusModId,
  sanitizeCatalogMods,
} from "./catalogEntries.js";

function lib(name: string, scope: "server" | "local", link?: string): LibraryMod {
  return { name, version: "1.0", category: "x", scope, link, fileSize: 100, path: `C:/mods/${name}.fbmod` };
}

function detail(modId: number, fileId: number, version = "1.0", pictureUrl?: string): NexusModDetail {
  return {
    modId,
    name: "M",
    author: "a",
    summary: "",
    endorsements: 0,
    downloads: 0,
    category: "Gameplay",
    likelyServerSide: true,
    version,
    updatedAt: "",
    description: "",
    files: [{ fileId, name: "main", version, kind: "main", sizeBytes: 1, description: "" }],
    ...(pictureUrl ? { pictureUrl } : {}),
  };
}

describe("entriesFromDownload", () => {
  it("keeps server and client-side mods, each with its scope", () => {
    const out = entriesFromDownload({ modId: 7, fileId: 9 }, [lib("A", "server"), lib("Skin", "local")]);
    expect(out.entries).toEqual([
      { name: "A", version: "1.0", scope: "server", nexusModId: 7, nexusFileId: 9, fileSize: 100 },
      { name: "Skin", version: "1.0", scope: "local", nexusModId: 7, nexusFileId: 9, fileSize: 100 },
    ]);
  });

  it("does not store a page URL", () => {
    const out = entriesFromDownload({ modId: 42, fileId: 1 }, [lib("A", "server", "https://n/A")]);
    expect(out.entries[0]).not.toHaveProperty("link");
    expect(out.entries[0]?.nexusModId).toBe(42);
  });
});

describe("parseNexusModId", () => {
  it("accepts only Battlefront II Nexus pages", () => {
    expect(parseNexusModId("https://www.nexusmods.com/starwarsbattlefront22017/mods/9291")).toBe(9291);
    expect(parseNexusModId("https://nexusmods.com/starwarsbattlefront22017/mods/5/?tab=files")).toBe(5);
    expect(parseNexusModId("https://www.nexusmods.com/skyrim/mods/9291")).toBeUndefined();
    expect(parseNexusModId("http://www.nexusmods.com/starwarsbattlefront22017/mods/1")).toBeUndefined();
  });
});

describe("sanitizeCatalogMods", () => {
  it("keeps client-side rows without Nexus ids", async () => {
    const out = await sanitizeCatalogMods([{ name: "Skin", version: "1", scope: "local", fileSize: 5 }], new FakeNexus());
    expect(out).toEqual([{ name: "Skin", version: "1", scope: "local", fileSize: 5 }]);
  });

  it("keeps rows with both ids, strips link, and looks up a page URL", async () => {
    const nexus = new FakeNexus();
    nexus.details.set(9, detail(9, 90, "2.0"));
    const out = await sanitizeCatalogMods(
      [
        { name: "A", version: "1", nexusModId: 1, nexusFileId: 2, link: "https://evil.example/x" },
        { name: "B", version: "2.0", link: "https://www.nexusmods.com/starwarsbattlefront22017/mods/9" },
        { name: "C", version: "1" },
      ],
      nexus,
    );
    expect(out).toEqual([
      { name: "A", version: "1", nexusModId: 1, nexusFileId: 2 },
      { name: "B", version: "2.0", nexusModId: 9, nexusFileId: 90 },
      { name: "C", version: "1", scope: "server" },
    ]);
  });

  it("keeps a page-URL row without ids when Nexus has no matching file", async () => {
    const nexus = new FakeNexus();
    const out = await sanitizeCatalogMods(
      [{ name: "B", version: "9.9", link: "https://www.nexusmods.com/starwarsbattlefront22017/mods/9" }],
      nexus,
    );
    expect(out).toEqual([{ name: "B", version: "9.9", scope: "server" }]);
  });
});

describe("entriesFromLibrary", () => {
  it("resolves header pages, adds cosmetics as client rows, and adds unlinked server mods without ids", async () => {
    const nexus = new FakeNexus();
    nexus.details.set(7, detail(7, 70, "1.0"));
    const out = await entriesFromLibrary(
      [
        lib("A", "server", "https://www.nexusmods.com/starwarsbattlefront22017/mods/7"),
        lib("Skin", "local", "https://www.nexusmods.com/starwarsbattlefront22017/mods/7"),
        lib("B", "server"),
      ],
      nexus,
    );
    expect(out).toEqual({
      entries: [
        { name: "A", version: "1.0", scope: "server", nexusModId: 7, nexusFileId: 70, fileSize: 100 },
        { name: "Skin", version: "1.0", scope: "local", fileSize: 100 },
        { name: "B", version: "1.0", scope: "server", fileSize: 100 },
      ],
      unlinked: 1,
    });
  });

  it("uses Nexus ids from the mods folder's download index when nothing is stored", async () => {
    const out = await entriesFromLibrary([{ ...lib("IOI", "server"), nexusModId: 3658, nexusFileId: 34662 }], new FakeNexus());
    expect(out).toEqual({
      entries: [{ name: "IOI", version: "1.0", scope: "server", nexusModId: 3658, nexusFileId: 34662, fileSize: 100 }],
      unlinked: 0,
    });
  });

  it("uses stored Nexus ids without a header page or live lookup", async () => {
    const pic = "https://staticdelivery.nexusmods.com/images/a.jpg";
    const out = await entriesFromLibrary(
      [lib("A", "server")],
      new FakeNexus(),
      new Map([[`A\u00001.0`, { nexusModId: 4, nexusFileId: 40, pictureUrl: pic }]]),
    );
    expect(out).toEqual({
      entries: [{ name: "A", version: "1.0", scope: "server", nexusModId: 4, nexusFileId: 40, fileSize: 100, pictureUrl: pic }],
      unlinked: 0,
    });
  });

  it("copies the Nexus thumbnail onto the collection row", async () => {
    const pic = "https://staticdelivery.nexusmods.com/images/a.jpg";
    const nexus = new FakeNexus();
    nexus.details.set(7, detail(7, 70, "1.0", pic));
    const out = await entriesFromLibrary(
      [lib("A", "server", "https://www.nexusmods.com/starwarsbattlefront22017/mods/7")],
      nexus,
    );
    expect(out.entries[0]?.pictureUrl).toBe(pic);
  });
});
