// Unit tests for fleet target legality on mapped state.
import { describe, expect, it } from "vitest";
import { fixtureGalaxy } from "../model/testing/fixtureViews.js";
import { FleetInteraction } from "./FleetInteraction.js";

describe("FleetInteraction", () => {
  it("lists lane neighbors as legal targets without self-hold", async () => {
    const view = await fixtureGalaxy();
    const ship = FleetInteraction.instance.ship(view, "a", "1");
    expect(ship.isJust).toBe(true);
    const from = ship.isJust ? ship.value.planetId : null;
    expect(from).toBeTruthy();
    const legal = FleetInteraction.instance.legalTargetIds(view, from!);
    expect(legal).not.toContain(from);
    expect(legal.length).toBeGreaterThan(0);
    for (const id of legal) {
      expect(FleetInteraction.instance.isLegalTarget(view, from, id)).toBe(true);
    }
  });

  /** Maps the dev planning match for side a. */
  function viewA() {
    return fixtureGalaxy();
  }

  it("finds shortest lane paths", async () => {
    const view = await viewA();
    const lead = FleetInteraction.instance.ship(view, "a", "1");
    const from = lead.isJust ? lead.value.planetId! : "";
    expect(FleetInteraction.instance.shortestPath(view, from, from)).toEqual([from]);
    for (const p of view.planets) {
      const path = FleetInteraction.instance.shortestPath(view, from, p.id);
      if (!path) continue;
      expect(path[0]).toBe(from);
      expect(path.at(-1)).toBe(p.id);
      for (const [a, b] of FleetInteraction.instance.pathLanes(path)) {
        expect(view.lanes.some(([x, y]) => (x === a && y === b) || (x === b && y === a))).toBe(true);
      }
    }
    expect(FleetInteraction.instance.shortestPath(view, from, "nope")).toBeNull();
  });

  it("opens an enemy planet and selects the viewer's own fleet", async () => {
    const view = await viewA();
    const enemyShip = FleetInteraction.instance.focusShip(view, "b", null);
    const ownShip = FleetInteraction.instance.ship(view, "a", "1");
    const enemy = enemyShip.isJust ? enemyShip.value.planetId! : "";
    const own = ownShip.isJust ? ownShip.value.planetId! : "";
    const idle = { moveMode: false, fleetFrom: null };
    expect(FleetInteraction.instance.pickOutcome(view, "a", idle, enemy)).toBe("select_planet");
    expect(FleetInteraction.instance.pickOutcome(view, "a", idle, own)).toBe("select_fleet");
    const moving = { moveMode: true, fleetFrom: own };
    expect(FleetInteraction.instance.pickOutcome(view, "a", moving, enemy)).toBe("destination");
    expect(FleetInteraction.instance.pickOutcome(view, "a", moving, own)).toBe("ignore");
  });

  it("plans targets and gates the Move button", () => {
    const plan = { isCommander: true, commanderOrder: null, myVote: "x" };
    expect(FleetInteraction.instance.plannedTarget(plan)).toBeNull();
    expect(FleetInteraction.instance.plannedTarget({ ...plan, commanderOrder: "p" })).toBe("p");
    expect(FleetInteraction.instance.plannedTarget({ ...plan, isCommander: false })).toBe("x");
    expect(FleetInteraction.instance.moveButtonPlanet("p", false, true)).toBe("p");
    expect(FleetInteraction.instance.moveButtonPlanet("p", true, true)).toBeNull();
    expect(FleetInteraction.instance.moveButtonPlanet("p", false, false)).toBeNull();
  });

  it("blocks fleet moves for observers", async () => {
    const view = await fixtureGalaxy("view-planning-spectator");
    expect(
      FleetInteraction.instance.canIssueFleetMoves(view, {
        playerID: "9",
        name: "Watch",
        role: "observer",
        side: null,
        connected: true,
        isHost: false,
        isCommander: false,
      }),
    ).toBe(false);
  });

  it("cycles own ships that share a planet and lists move orders", async () => {
    const view = await viewA();
    const fleet = view.fleets.find((row) => row.side === "a");
    const first = fleet?.ships.find((ship) => ship.id === "1");
    const second = fleet?.ships.find((ship) => ship.id === "2");
    expect(first?.planetId).toBeTruthy();
    if (second && first?.planetId) second.planetId = first.planetId;
    const at = FleetInteraction.instance.shipsAt(view, "a", first!.planetId!);
    expect(at.map((ship) => ship.id)).toEqual(["1", "2"]);
    expect(FleetInteraction.instance.cycleShip(at, null)?.id).toBe("1");
    expect(FleetInteraction.instance.cycleShip(at, "1")?.id).toBe("2");
    expect(FleetInteraction.instance.cycleShip(at, "2")?.id).toBe("1");
    expect(FleetInteraction.instance.cycleShip([], null)).toBeNull();
    const moves = FleetInteraction.instance.moveOrders(view);
    expect(moves.some((row) => row.fleetId === "1" && row.side === "a" && row.to.length > 0)).toBe(true);
    if (second) second.destroyed = true;
    expect(FleetInteraction.instance.moveOrders(view).some((row) => row.fleetId === "2")).toBe(false);
    expect(FleetInteraction.instance.shipsAt(view, "a", first!.planetId!)).toHaveLength(1);
  });

  /** Ship a-1's origin, one neighbor of it, and both sides' second-party ships, on a fresh view. */
  async function neighborSetup() {
    const view = await viewA();
    const lead = FleetInteraction.instance.ship(view, "a", "1");
    const origin = lead.isJust ? lead.value.planetId! : "";
    const dest = view.planets.find((planet) => FleetInteraction.instance.hopLanes(view, origin, planet.id).length > 0)!;
    const friend = view.fleets.find((fleet) => fleet.side === "a")!.ships.find((ship) => ship.id === "2")!;
    const enemy = view.fleets.find((fleet) => fleet.side === "b")!.ships[0]!;
    return { view, origin, dest, friend, enemy };
  }

  it("blocks a move onto a friendly ship, whoever owns the planet", async () => {
    const { view, dest, friend } = await neighborSetup();
    friend.planetId = dest.id;
    for (const owner of ["a", "b", null] as const) {
      dest.owner = owner;
      expect(FleetInteraction.instance.orderBlockReason(view, "a", "1", dest.id)).toBe(
        "A fleet already occupies that planet.",
      );
    }
  });

  it("allows a move onto an enemy ship, whoever owns the planet", async () => {
    const { view, dest, enemy } = await neighborSetup();
    enemy.planetId = dest.id;
    for (const owner of ["a", "b", null] as const) {
      dest.owner = owner;
      expect(FleetInteraction.instance.orderBlockReason(view, "a", "1", dest.id)).toBeNull();
    }
  });

  it("treats a click on an enemy hull as a destination only while moving", () => {
    const moving = { moveMode: true, fleetFrom: "corellia" };
    expect(FleetInteraction.instance.hullPicksDestination("a", moving, "b")).toBe(true);
    expect(FleetInteraction.instance.hullPicksDestination("a", moving, "a")).toBe(false);
    expect(FleetInteraction.instance.hullPicksDestination("a", { moveMode: false, fleetFrom: "corellia" }, "b")).toBe(false);
  });

  it("rejects a hold and replaces a vote", async () => {
    const { view, origin } = await neighborSetup();
    expect(FleetInteraction.instance.orderBlockReason(view, "a", "1", origin)).toBe(
      "Fleets jump one lane per turn.",
    );
    const current = (await fixtureGalaxy("view-planning-seat2")).myVote;
    expect(current).toEqual({ fleetId: "1", target: "corellia" });
    expect(
      FleetInteraction.instance.voteReplaces(current, { fleetId: "2", target: "bespin" }),
    ).toBe(true);
    expect(
      FleetInteraction.instance.voteReplaces(current, { fleetId: "1", target: "corellia" }),
    ).toBe(false);
  });

  it("allows only one move or hold per side", async () => {
    const view = await viewA();
    expect(FleetInteraction.instance.canSetMoveOrHold(view, "a", "1")).toBe(true);
    expect(FleetInteraction.instance.canSetMoveOrHold(view, "a", "2")).toBe(false);
    expect(FleetInteraction.instance.ship(view, "a", "missing").isNothing).toBe(true);
    const second = FleetInteraction.instance.shipAt(view, "a", "moncala");
    expect(second.isJust && second.value.id).toBe("2");
  });
});
