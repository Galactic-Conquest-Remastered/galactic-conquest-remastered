// Pins when a joiner entering a running campaign is held in the lobby for mod sync.
import { describe, expect, it } from "vitest";
import { fixtureView } from "../galaxy/model/testing/fixtureViews.js";
import { joinerNeedsLobby, joinerWaitsForMods } from "./ModLobbyGate.js";

describe("joinerWaitsForMods", () => {
  it("lets a joiner through when the campaign has no mods", async () => {
    expect(joinerWaitsForMods(await fixtureView("view-planning-seat2"))).toBe(false);
  });

  it("holds a joiner the server lists as unsynced while this PC lacks the mods", async () => {
    expect(joinerWaitsForMods(await fixtureView("view-lobby-joiner"))).toBe(true);
  });

  it("lets a joiner through once the server no longer lists them as unsynced", async () => {
    const view = await fixtureView("view-lobby-joiner");
    expect(joinerWaitsForMods({ ...view, unsynced: view.unsynced.filter((id) => id !== "2") })).toBe(false);
  });
});

describe("joinerNeedsLobby", () => {
  it("holds a playing seat that has not picked a side yet", async () => {
    const view = await fixtureView("view-planning-seat2");
    expect(joinerNeedsLobby(view)).toBe(false);
    expect(joinerNeedsLobby({ ...view, you: view.you ? { ...view.you, side: null } : null })).toBe(true);
  });
});
