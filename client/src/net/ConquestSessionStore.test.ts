// Snapshot store: starts connecting, derives the local seat from each view (observers included), and notifies.
import { describe, expect, it } from "vitest";
import { fixtureView } from "../galaxy/model/testing/fixtureViews.js";
import { ConquestSessionStore } from "./ConquestSessionStore.js";

describe("ConquestSessionStore", () => {
  it("starts connecting with no view and an empty event log", () => {
    const store = new ConquestSessionStore("4");
    expect(store.getSnapshot()).toMatchObject({ status: "connecting", view: undefined, playerID: "4", closedReason: null });
    expect(store.getSnapshot().events.entries).toEqual([]);
  });

  it("derives the local seat with its host and commander flags from the view", async () => {
    const store = new ConquestSessionStore("0");
    store.update({ view: await fixtureView(), status: "connected" });
    expect(store.getSnapshot().localPlayer).toEqual({
      playerID: "0",
      name: "Dev_Rebel",
      role: "player",
      side: "a",
      connected: true,
      isHost: true,
      isCommander: true,
    });
  });

  it("has no local seat for a spectator view", async () => {
    const store = new ConquestSessionStore("9");
    store.update({ view: await fixtureView("view-planning-spectator") });
    expect(store.getSnapshot().localPlayer).toBeUndefined();
  });

  it("notifies subscribers until they unsubscribe", () => {
    const store = new ConquestSessionStore("0");
    let calls = 0;
    const off = store.subscribe(() => {
      calls += 1;
    });
    store.update({ status: "connected" });
    off();
    store.update({ status: "disconnected" });
    expect(calls).toBe(1);
  });
});
