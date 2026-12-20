// LocalLobbyDraft store subscription and patch behavior.
import { DEFAULT_GALAXY_ID } from "@shared/galaxy/defaults.js";
import { describe, expect, it } from "vitest";
import { LocalLobbyDraft } from "./LocalLobbyDraft.js";

describe("LocalLobbyDraft", () => {
  it("patches campaign name and notifies subscribers", () => {
    const store = LocalLobbyDraft.instance;
    store.reset("Alpha");
    let seen = store.getSnapshot().name;
    const unsub = store.subscribe(() => {
      seen = store.getSnapshot().name;
    });
    store.patch({ name: "Beta" });
    unsub();
    expect(seen).toBe("Beta");
    expect(store.getSnapshot().galaxyId).toBe(DEFAULT_GALAXY_ID);
  });

  it("gives a new singleplayer campaign no turn timer and shared stock, and leaves the multiplayer default alone", () => {
    const store = LocalLobbyDraft.instance;
    store.resetSingleplayer("Solo");
    expect(store.getSnapshot().gameplay.turnSeconds).toBe(0);
    expect(store.getSnapshot().gameplay.modes).toEqual({ reinforcement: "count", vehicle: "count", hero: "count" });
    store.reset("Party");
    expect(store.getSnapshot().gameplay.turnSeconds).toBe(180);
    expect(store.getSnapshot().gameplay.modes).toEqual({ reinforcement: "count", vehicle: "count", hero: "count" });
    expect(store.getSnapshot().botFillTeams).toBe(false);
    expect(store.getSnapshot().botFillCapacity).toBe(true);
    expect(store.getSnapshot().battleSize).toBe("vanilla");
    store.resetSingleplayer("Solo again");
    store.patch({ gameplay: { turnSeconds: 120 } });
    expect(store.getSnapshot().gameplay.turnSeconds).toBe(120);
  });

  it("lists shipped galaxies from glob", () => {
    const options = LocalLobbyDraft.instance.galaxyOptions();
    const galaxy = options.find((row) => row.id === DEFAULT_GALAXY_ID);
    expect(galaxy?.supportsCapitals).toBe(true);
  });

  it("patches max ships and win condition", () => {
    const store = LocalLobbyDraft.instance;
    store.reset("Alpha");
    store.patch({ gameplay: { maxShips: 6 }, winCondition: "capital" });
    expect(store.getSnapshot().gameplay.maxShips).toBe(6);
    expect(store.getSnapshot().winCondition).toBe("capital");
  });

  it("lists shipped factions and classic matchup presets", () => {
    const factions = LocalLobbyDraft.instance.factionOptions();
    expect(factions.map((f) => f.id)).toContain("galactic-republic");
    expect(factions.map((f) => f.id)).toContain("first-order");

    const presets = LocalLobbyDraft.instance.matchupPresets();
    const gcw = presets.find((row) => row.id === "galactic-civil-war");
    expect(gcw?.factions).toEqual({
      a: { id: "rebel-alliance", name: "Rebel Alliance" },
      b: { id: "galactic-empire", name: "Galactic Empire" },
    });
  });

  it("patches mixed cross-era factions independently", () => {
    const store = LocalLobbyDraft.instance;
    store.reset("Mixed");
    store.patch({ factions: { a: "galactic-republic", b: "first-order" } });
    expect(store.getSnapshot().factions).toEqual({
      a: "galactic-republic",
      b: "first-order",
    });
  });
});
