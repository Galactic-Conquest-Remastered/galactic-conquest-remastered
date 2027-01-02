// Saves listed by app 0.1.1 (a `singleplayer` flag, or none) keep their mode under the singleplayer, co-op and PvP names.
import { describe, expect, it, vi } from "vitest";
import { InfoSchema } from "../net/wire/http.js";
import { playOf } from "@shared/game/play.js";

/** A Map-backed localStorage, as this test environment has none. */
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, String(value)),
  };
}

/** A catalog row as app 0.1.1 wrote it. */
function oldRow(id: string, flags: { singleplayer?: boolean }) {
  return {
    id,
    matchID: id,
    serverOrigin: "http://127.0.0.1:1",
    playerID: "0",
    role: "host",
    campaignName: `Campaign ${id}`,
    matchupLabel: "Rebels vs Empire",
    savedAt: 1,
    ...flags,
  };
}

describe("a save catalog written by app 0.1.1", () => {
  it("reads solo saves as singleplayer and every other save as PvP, never co-op", async () => {
    vi.stubGlobal("localStorage", memoryStorage());
    localStorage.setItem(
      "battlefront.conquest.catalog",
      JSON.stringify([oldRow("solo", { singleplayer: true }), oldRow("versus", { singleplayer: false }), oldRow("oldest", {})]),
    );
    const { SessionCatalog } = await import("./SessionCatalog.js");
    const catalog = SessionCatalog.instance;

    expect(catalog.listSaves("singleplayer").map((entry) => entry.id)).toEqual(["solo"]);
    expect(catalog.listSaves("pvp").map((entry) => entry.id).sort()).toEqual(["oldest", "versus"]);
    expect(catalog.listSaves("coop")).toEqual([]);
    expect(catalog.find("solo")).not.toHaveProperty("singleplayer");
  });

  it("lets a campaign be renamed and deleted like any other, with no saved settings to go with it", async () => {
    vi.resetModules();
    vi.stubGlobal("localStorage", memoryStorage());
    localStorage.setItem("battlefront.conquest.catalog", JSON.stringify([oldRow("solo", { singleplayer: true }), oldRow("other", {})]));
    const { SessionCatalog } = await import("./SessionCatalog.js");
    const catalog = SessionCatalog.instance;
    const before = catalog.find("solo")!;

    catalog.rename("solo", "  Outer Rim ");

    expect(catalog.find("solo")).toEqual({ ...before, campaignName: "Outer Rim" });
    expect(localStorage.getItem("battlefront.conquest.catalog")).toContain("Outer Rim");
    catalog.remove("solo");
    expect(catalog.listHostedSaves().map((entry) => entry.id)).toEqual(["other"]);
  });
});

describe("what a host on app 0.1.1 reports", () => {
  /** Campaign info as 0.1.1 sends it: a `singleplayer` flag and no `play`. */
  const info = {
    name: "Old host",
    factions: { a: { id: "rebel-alliance", name: "Rebels" }, b: { id: "galactic-empire", name: "Empire" } },
    matchID: "old",
    players: 1,
    max: 8,
    phase: "lobby",
    joinPasswordRequired: false,
    hostingMode: "local",
    singleplayer: false,
    modsEditable: true,
    galaxy: { name: "Classic", planetCount: 20 },
  };

  it("still parses, as a PvP campaign from an older protocol", () => {
    const parsed = InfoSchema.parse(info);
    expect(parsed.play).toBe("pvp");
  });

  it.each([
    [{ singleplayer: true }, "singleplayer"],
    [{ singleplayer: false }, "pvp"],
    [{}, "pvp"],
    [{ play: "coop" as const, singleplayer: true }, "coop"],
  ])("reads %o as %s", (row, play) => {
    expect(playOf(row)).toBe(play);
  });
});
