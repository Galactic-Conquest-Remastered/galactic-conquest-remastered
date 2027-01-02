// Shipyard eligibility and the commander instant-buy widget over a Rust-generated planning view.
import { describe, expect, it } from "vitest";
import { planetShipYard } from "../ships/ShipYardSection.js";
import { ShipYard } from "./ShipYard.js";
import { fixtureGalaxy } from "./testing/fixtureViews.js";
import type { GalaxyViewState } from "./types.js";

/** The planet row of a view. */
function planet(view: GalaxyViewState, id: string) {
  const row = view.planets.find((candidate) => candidate.id === id);
  if (!row) throw new Error(`no planet ${id}`);
  return row;
}

/** The view with side A's newly bought ship (id 2, on the moncala shipyard) taken back out and enough credits to buy one. */
function withoutNewShip(view: GalaxyViewState): GalaxyViewState {
  const fleets = view.fleets.map((fleet) => (fleet.side === "a" ? { ...fleet, ships: fleet.ships.filter((ship) => ship.id !== "2") } : fleet));
  const treasury = { ...view.treasury, credits: Math.max(view.treasury.credits, 3000) };
  return { ...view, fleets, treasury };
}

/** The view with a shipyard bonus added to one planet. */
function withShipyard(view: GalaxyViewState, id: string, factions?: string[]): GalaxyViewState {
  const planets = view.planets.map((row) =>
    row.id === id ? { ...row, bonuses: [...row.bonuses, { type: "shipyard" as const, percent: 10, ...(factions ? { factions } : {}) }] } : row,
  );
  return { ...view, planets };
}

describe("ShipYard", () => {
  it("allows a ship only on an empty owned shipyard the treasury covers", async () => {
    const view = withoutNewShip(await fixtureGalaxy());
    expect(ShipYard.instance.canBuyShipAt(view, "moncala").isOk).toBe(true);
    expect(planetShipYard(view, planet(view, "moncala"))).toMatchObject({ planetId: "moncala", cost: 2700, affordable: true });
  });

  it("never offers a purchase on the capital, even an empty one", async () => {
    const view = withoutNewShip(await fixtureGalaxy());
    const capital = planet(view, "yavin4");
    expect(capital.isCapital).toBe(true);
    expect(view.fleets.some((fleet) => fleet.ships.some((ship) => ship.planetId === "yavin4"))).toBe(false);
    const result = ShipYard.instance.canBuyShipAt(view, "yavin4");
    expect(result.isErr ? result.error : null).toBe("no-yard");
    expect(planetShipYard(view, capital)).toBeNull();
  });

  it("offers a capital that also carries a shipyard for the viewer's faction", async () => {
    const view = withShipyard(withoutNewShip(await fixtureGalaxy()), "yavin4");
    expect(ShipYard.instance.canBuyShipAt(view, "yavin4").isOk).toBe(true);
  });

  it("refuses a shipyard that already holds a ship", async () => {
    const view = await fixtureGalaxy();
    const full = ShipYard.instance.canBuyShipAt(view, "moncala");
    expect(full.isErr ? full.error : null).toBe("occupied");
    expect(planetShipYard(view, planet(view, "moncala"))).toBeNull();
  });

  it("refuses an owned, empty world that is not a shipyard", async () => {
    const view = withoutNewShip(await fixtureGalaxy());
    const hoth = ShipYard.instance.canBuyShipAt(view, "hoth");
    expect(hoth.isErr ? hoth.error : null).toBe("no-yard");
    expect(planetShipYard(view, planet(view, "hoth"))).toBeNull();
  });

  it("offers a shipyard that covers the viewer's faction, not one scoped to the other", async () => {
    const base = withoutNewShip(await fixtureGalaxy());
    const mine = withShipyard(base, "hoth", [base.factions.a.id]);
    expect(ShipYard.instance.canBuyShipAt(mine, "hoth").isOk).toBe(true);
    expect(planetShipYard(mine, planet(mine, "hoth"))).toMatchObject({ planetId: "hoth" });
    const theirs = withShipyard(base, "hoth", [base.factions.b.id]);
    const blocked = ShipYard.instance.canBuyShipAt(theirs, "hoth");
    expect(blocked.isErr ? blocked.error : null).toBe("no-yard");
    expect(ShipYard.instance.canBuyShipAt(withShipyard(base, "hoth"), "hoth").isOk).toBe(true);
  });

  it("never offers the commander's buy to a teammate", async () => {
    const mate = withoutNewShip(await fixtureGalaxy("view-planning-seat2"));
    expect(planetShipYard(mate, planet(mate, "moncala"))).toBeNull();
  });

  it("blocks funds, a pending friendly move, and the ship cap", async () => {
    const view = withoutNewShip(await fixtureGalaxy());
    const broke = { ...view, treasury: { credits: 200 } };
    const funds = ShipYard.instance.canBuyShipAt(broke, "moncala");
    expect(funds.isErr ? funds.error : null).toBe("funds");
    expect(ShipYard.instance.canBuyShipAt(view, "fondor").isErr).toBe(true);
    const fleets = view.fleets.map((fleet) => (fleet.side === "a" ? { ...fleet, maxShips: 1 } : fleet));
    const capped = ShipYard.instance.canBuyShipAt({ ...view, fleets }, "moncala");
    expect(capped.isErr ? capped.error : null).toBe("at-max");
    const waits = view.fleets.map((fleet) =>
      fleet.side === "a" ? { ...fleet, maxShips: fleet.ships.length + 1, respawning: { shipId: "9", planetId: "yavin", turns: 1 } } : fleet,
    );
    const held = ShipYard.instance.canBuyShipAt({ ...view, fleets: waits }, "moncala");
    expect(held.isErr ? held.error : null).toBe("at-max");
  });
});
