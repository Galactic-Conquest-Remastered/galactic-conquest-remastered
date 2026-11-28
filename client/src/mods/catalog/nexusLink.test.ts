// Pasted Nexus link parsing and the check against a mod's Nexus file list.
import { describe, expect, it } from "vitest";
import { FakeNexus } from "../ports/NexusPort.js";
import type { NexusFile, NexusModDetail } from "../types.js";
import { checkNexusLink, parseNexusLink } from "./nexusLink.js";

// A Nexus file row of this id and version.
function file(fileId: number, version: string): NexusFile {
  return { fileId, name: `File ${fileId}`, version, kind: "main", sizeBytes: 1, description: "" };
}

// Mod detail with the given files and a Nexus thumbnail.
function detail(modId: number, files: NexusFile[]): NexusModDetail {
  return {
    modId,
    name: `Mod${modId}`,
    author: "a",
    summary: "",
    pictureUrl: "https://staticdelivery.nexusmods.com/images/x.jpg",
    endorsements: 0,
    downloads: 0,
    category: "Gameplay",
    likelyServerSide: true,
    version: "",
    updatedAt: "",
    description: "",
    files,
  };
}

const PAGE = "https://www.nexusmods.com/starwarsbattlefront22017/mods/3658";

describe("parseNexusLink", () => {
  it("reads the mod id, and the file id from a files-tab link", () => {
    expect(parseNexusLink(PAGE)).toEqual({ modId: 3658 });
    expect(parseNexusLink(`${PAGE}/`)).toEqual({ modId: 3658 });
    expect(parseNexusLink(`${PAGE}?tab=files&file_id=34662`)).toEqual({ modId: 3658, fileId: 34662 });
    expect(parseNexusLink("https://nexusmods.com/games/starwarsbattlefront22017/mods/12?tab=files")).toEqual({ modId: 12 });
  });

  it("rejects other games, hosts, schemes and junk", () => {
    expect(parseNexusLink("https://www.nexusmods.com/skyrim/mods/3658")).toBeUndefined();
    expect(parseNexusLink("https://evil.example/starwarsbattlefront22017/mods/3658")).toBeUndefined();
    expect(parseNexusLink("http://www.nexusmods.com/starwarsbattlefront22017/mods/3658")).toBeUndefined();
    expect(parseNexusLink("https://www.nexusmods.com/starwarsbattlefront22017/mods/abc")).toBeUndefined();
    expect(parseNexusLink("not a link")).toBeUndefined();
  });
});

describe("checkNexusLink", () => {
  it("links the one file of the mod's version, with the Nexus thumbnail", async () => {
    const nexus = new FakeNexus();
    nexus.details.set(3658, detail(3658, [file(1, "7.01"), file(2, "7.02")]));
    expect(await checkNexusLink(nexus, PAGE, { name: "IOI", version: "7.02" })).toEqual({
      kind: "linked",
      modId: 3658,
      fileId: 2,
      pictureUrl: "https://staticdelivery.nexusmods.com/images/x.jpg",
    });
  });

  it("asks which file when several share the version", async () => {
    const nexus = new FakeNexus();
    nexus.details.set(3658, detail(3658, [file(1, "1.23"), file(2, "1.23")]));
    const outcome = await checkNexusLink(nexus, PAGE, { name: "IOI", version: "1.23" });
    expect(outcome.kind).toBe("choose");
    expect(outcome.kind === "choose" ? outcome.files.map((f) => f.fileId) : []).toEqual([1, 2]);
  });

  it("checks a named file belongs to the mod and is the mod's version", async () => {
    const nexus = new FakeNexus();
    nexus.details.set(3658, detail(3658, [file(1, "1.0"), file(2, "2.0")]));
    const mod = { name: "IOI", version: "2.0" };
    expect(await checkNexusLink(nexus, `${PAGE}?file_id=2`, mod)).toMatchObject({ kind: "linked", fileId: 2 });
    expect(await checkNexusLink(nexus, `${PAGE}?file_id=1`, mod)).toEqual({
      kind: "error",
      message: "That Nexus file is version 1.0, not 2.0.",
    });
    expect(await checkNexusLink(nexus, `${PAGE}?file_id=9`, mod)).toEqual({
      kind: "error",
      message: "That file is not on this Nexus mod.",
    });
  });

  it("fails for a bad link, an unknown mod, or no file of the version", async () => {
    const nexus = new FakeNexus();
    nexus.details.set(3658, detail(3658, [file(1, "1.0")]));
    expect((await checkNexusLink(nexus, "https://x.example", { name: "A", version: "1.0" })).kind).toBe("error");
    expect((await checkNexusLink(nexus, "https://www.nexusmods.com/starwarsbattlefront22017/mods/1", { name: "A", version: "1.0" })).kind).toBe("error");
    expect(await checkNexusLink(nexus, PAGE, { name: "A", version: "3.0" })).toEqual({
      kind: "error",
      message: "That Nexus mod has no file of version 3.0.",
    });
  });
});
