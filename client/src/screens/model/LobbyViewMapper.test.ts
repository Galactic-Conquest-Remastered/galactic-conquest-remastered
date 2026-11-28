// LobbyViewMapper roster, facts, and unsynced rows over Rust-generated lobby views.
import { describe, expect, it } from "vitest";
import { fixtureView } from "../../galaxy/model/testing/fixtureViews.js";
import { LobbyViewMapper } from "./LobbyViewMapper.js";

describe("LobbyViewMapper", () => {
  const mapper = LobbyViewMapper.instance;

  it("builds roster rows sorted by name with the server's host flag", async () => {
    const rows = mapper.roster(await fixtureView("view-lobby-joiner"), "2");
    expect(rows.map((row) => row.name)).toEqual(["Dev_Empire", "Dev_Rebel", "Porkins_R", "Wedge_A"]);
    expect(rows.find((row) => row.id === "0")?.host).toBe(true);
    expect(rows.find((row) => row.id === "2")?.you).toBe(true);
  });

  it("gives each playing seat its mod sync from the server's unsynced list", async () => {
    const rows = mapper.roster(await fixtureView("view-lobby-host"), "0");
    expect(rows.find((row) => row.id === "2")?.sync).toEqual({ synced: false, pct: 0 });
    expect(rows.find((row) => row.id === "1")?.sync).toEqual({ synced: true, pct: 100 });
  });

  it("gives no mod sync when the campaign has no mods", async () => {
    expect(mapper.roster(await fixtureView(), "0").every((row) => row.sync === null)).toBe(true);
  });

  it("leaves offline seats out of the roster and the counts", async () => {
    const view = await fixtureView("view-lobby-host");
    const offline = { ...view, players: view.players.map((row) => (row.id === "2" ? { ...row, connected: false } : row)) };
    expect(mapper.roster(offline, "0").map((row) => row.id)).not.toContain("2");
    expect(mapper.sideCount(offline, "a")).toBe(mapper.sideCount(view, "a") - (view.players.find((row) => row.id === "2")?.side === "a" ? 1 : 0));
    expect(mapper.campaignFacts(offline, [], "0").playerCount).toBe(view.players.length - 1);
  });

  it("counts players per side", async () => {
    const view = await fixtureView("view-lobby-host");
    expect(mapper.sideCount(view, "a")).toBe(3);
    expect(mapper.sideCount(view, "b")).toBe(1);
  });

  it("marks a side full at half of max players, not counting offline seats", async () => {
    const view = await fixtureView("view-lobby-host");
    const capped = (maxPlayers: number) => ({ ...view, settings: { ...view.settings, maxPlayers } });
    expect(mapper.sideFull(capped(6), "a")).toBe(true);
    expect(mapper.sideFull(capped(6), "b")).toBe(false);
    expect(mapper.sideFull(capped(8), "a")).toBe(false);
    const offline = { ...capped(6), players: view.players.map((row) => ({ ...row, connected: false })) };
    expect(mapper.sideFull(offline, "a"), "offline seats filled a side the roster shows empty").toBe(false);
  });

  it("names the host for a joiner and as you for the host", async () => {
    expect(mapper.campaignFacts(await fixtureView("view-lobby-joiner"), [], "2").hostName).toBe("Dev_Rebel");
    expect(mapper.campaignFacts(await fixtureView("view-lobby-host"), [], "0").hostName).toBe("Dev_Rebel (you)");
  });

  it("labels the galaxy from the catalog list when it knows the galaxy", async () => {
    const view = await fixtureView("view-lobby-host");
    const facts = mapper.campaignFacts(view, [{ id: view.settings.galaxyId, name: "Mock", planetCount: 13 }], "0");
    expect(facts.galaxyLabel).toContain("13 planets");
    expect(facts.playerCount).toBe(4);
  });

  it("lists other players the server reports unsynced, with downloaded/total counts", async () => {
    const rows = mapper.unsyncedPlayers(await fixtureView("view-lobby-host"), "0");
    expect(rows).toEqual([
      { id: "3", name: "Porkins_R", synced: 0, total: 1 },
      { id: "2", name: "Wedge_A", synced: 0, total: 1 },
    ]);
  });

  it("lists no unsynced players when the campaign has no mods", async () => {
    expect(mapper.unsyncedPlayers(await fixtureView(), "0")).toEqual([]);
  });

  it("builds mod sync counts and sort order", () => {
    const view = mapper.modSyncView(
      [
        { name: "Alpha", version: "1.0", fileSize: 100, nexusModId: 1, nexusFileId: 10 },
        { name: "Beta", version: "2.0", fileSize: 50, nexusModId: 2, nexusFileId: 20 },
      ],
      [
        { name: "Alpha", version: "1.0", status: "synced" },
        { name: "Beta", version: "2.0", status: "missing" },
      ],
    );
    expect(view.installed).toBe(1);
    expect(view.rows[0]?.name).toBe("Beta");
  });
});
