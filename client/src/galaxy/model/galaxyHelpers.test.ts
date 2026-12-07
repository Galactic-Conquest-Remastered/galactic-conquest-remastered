// Lane territory owners: waypoints count as the side whose planets they sit between.
import { describe, expect, it } from "vitest";
import { territoryOwners } from "./galaxyHelpers.js";
import type { GalaxyViewState, Lane, Side } from "./types.js";

type Site = { id: string; owner?: Side | null; waypoint?: boolean };

/** Minimal view: sites and lanes, nothing else territory reads. */
function view(sites: Site[], lanes: Lane[]): GalaxyViewState {
  const planets = sites.map((site) => ({
    id: site.id,
    owner: site.waypoint ? null : (site.owner ?? null),
    capturable: !site.waypoint,
  }));
  return { planets, lanes } as unknown as GalaxyViewState;
}

describe("territoryOwners", () => {
  it("gives a waypoint between two same-side planets that side", () => {
    const owners = territoryOwners(
      view(
        [{ id: "endor", owner: "a" }, { id: "coruscant", owner: "a" }, { id: "j", waypoint: true }],
        [
          ["endor", "j"],
          ["j", "coruscant"],
        ],
      ),
    );
    expect(owners.get("j")).toBe("a");
    expect(owners.get("endor")).toBe("a");
  });

  it("leaves a waypoint neutral when its planets differ or one is neutral", () => {
    const sites: Site[] = [
      { id: "p", owner: "a" },
      { id: "q", owner: "b" },
      { id: "r", owner: null },
      { id: "j", waypoint: true },
      { id: "k", waypoint: true },
    ];
    const owners = territoryOwners(
      view(sites, [
        ["p", "j"],
        ["j", "q"],
        ["p", "k"],
        ["k", "r"],
      ]),
    );
    expect(owners.get("j")).toBeNull();
    expect(owners.get("k")).toBeNull();
  });

  it("carries the owner along a chain of waypoints", () => {
    const owners = territoryOwners(
      view(
        [{ id: "p", owner: "b" }, { id: "q", owner: "b" }, { id: "j", waypoint: true }, { id: "k", waypoint: true }],
        [
          ["p", "j"],
          ["j", "k"],
          ["k", "q"],
        ],
      ),
    );
    expect(owners.get("j")).toBe("b");
    expect(owners.get("k")).toBe("b");
  });

  it("leaves a dead-end waypoint with one planet neutral", () => {
    const owners = territoryOwners(view([{ id: "p", owner: "a" }, { id: "j", waypoint: true }], [["p", "j"]]));
    expect(owners.get("j")).toBeNull();
  });
});
