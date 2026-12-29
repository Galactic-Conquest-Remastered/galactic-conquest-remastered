// Badge, one-vote preview, and occupied-destination rows.
import { describe, expect, it } from "vitest";
import { fixtureGalaxy } from "../model/testing/fixtureViews.js";
import { FleetInteraction } from "./FleetInteraction.js";
import { FleetVoteMarks, OCCUPIED_PLANET } from "./FleetVoteMarks.js";

describe("FleetVoteMarks", () => {
  /** Side A view of the dev planning match. */
  function viewA() {
    return fixtureGalaxy();
  }

  it("shows a tally on every ship that has votes", async () => {
    const view = await viewA();
    const focus = FleetInteraction.instance.ship(view, "a", "1");
    const badges = FleetVoteMarks.instance.badges({
      state: view,
      side: "a",
      focusId: focus.isJust ? focus.value.id : null,
      focusOrder: focus.isJust ? focus.value.order : null,
      viewerName: "Dev_Rebel",
      current: null,
      pending: null,
      voters: view.voters,
    });
    expect(badges.map((badge) => badge.fleetId).sort()).toEqual(["1", "2"]);
    const other = badges.find((badge) => badge.fleetId === "2");
    expect(other?.compact).toBe(true);
    expect(other?.rows[0]?.label).toBe("Kashyyyk");
    expect(other?.rows[0]?.count).toBe(1);
  });

  it("moves the viewer's tally onto the newly voted ship", async () => {
    const view = await viewA();
    const ship = FleetInteraction.instance.ship(view, "a", "1");
    if (ship.isNothing) throw new Error("missing ship");
    const current = { fleetId: "1", target: "corellia" };
    const pending = { fleetId: "2", target: "moncala" };
    const voted = { ...ship.value, votes: { ...ship.value.votes, myVote: "corellia" } };
    const left = FleetVoteMarks.instance.previewVotes(voted, "Wedge_A", current, pending);
    expect(left.voters.some((voter) => voter.name === "Wedge_A")).toBe(false);
    const other = FleetInteraction.instance.ship(view, "a", "2");
    if (other.isNothing) throw new Error("missing ship");
    const joined = FleetVoteMarks.instance.previewVotes(other.value, "Wedge_A", current, pending);
    expect(joined.myVote).toBe("moncala");
    expect(joined.count).toBe(other.value.votes.count + 1);
  });

  it("blocks a neighbor holding a friendly ship and opens one holding an enemy ship", async () => {
    const view = await viewA();
    const found = FleetInteraction.instance.ship(view, "a", "1");
    if (found.isNothing) throw new Error("missing ship");
    const ship = found.value;
    if (!ship.planetId) throw new Error("ship has no planet");
    const neighbors = view.lanes
      .filter(([a, b]) => a === ship.planetId || b === ship.planetId)
      .map(([a, b]) => (a === ship.planetId ? b : a));
    const target = neighbors.find((id) => view.planets.find((planet) => planet.id === id)?.owner !== "b");
    const friend = view.fleets.find((fleet) => fleet.side === "a")?.ships.find((row) => row.id === "2");
    const enemy = view.fleets.find((fleet) => fleet.side === "b")?.ships[0];
    if (!enemy || !friend || !target) throw new Error("missing neighbor");
    const home = friend.planetId;
    friend.planetId = target;
    const blocked = FleetVoteMarks.instance.destinationRows(view, "a", ship, "Dev_Rebel", null, null);
    expect(blocked.find((row) => row.key === target)?.blocked).toBe(OCCUPIED_PLANET);
    expect(
      FleetVoteMarks.instance.blockedDestinations(view, "a", ship.planetId).some((row) => row.planetId === target),
    ).toBe(true);
    friend.planetId = home;
    enemy.planetId = target;
    const open = FleetVoteMarks.instance.destinationRows(view, "a", ship, "Dev_Rebel", null, null);
    expect(open.find((row) => row.key === target)?.blocked).toBeNull();
    expect(
      FleetVoteMarks.instance.blockedDestinations(view, "a", ship.planetId).some((row) => row.planetId === target),
    ).toBe(false);
  });
});
