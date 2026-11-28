// Tests the commander-order notice reducer: new and changed orders, cleared orders, TTL, and the cap.
import { describe, expect, it } from "vitest";
import { orderTargets, reconcileOrderNotices, type OrderNotice } from "./ships/CommanderOrderNotices.js";
import type { FleetShipView } from "./model/types.js";

const NO_VOTES = { count: 0, myVote: null, voters: [] };

/** A parked ship with an optional move order. */
function ship(id: string, planetId: string, to: string | null): FleetShipView {
  return {
    id,
    planetId,
    order: to ? { kind: "move", to } : null,
    destroyed: false,
    purchasedTurn: null,
    regeneratedTurn: null,
    votes: NO_VOTES,
  };
}

const ORIGIN = (id: string) => ({ "1": "naboo", "2": "kuat", "3": "hoth", "4": "endor" })[id] ?? null;

describe("reconcileOrderNotices", () => {
  it("adds a notice for a new order and replaces it when the order changes", () => {
    let items: OrderNotice[] = reconcileOrderNotices({
      current: [],
      prev: { "1": null },
      next: { "1": "corellia" },
      originOf: ORIGIN,
      now: 1000,
    });
    expect(items).toMatchObject([{ fleetId: "1", from: "naboo", to: "corellia" }]);
    items = reconcileOrderNotices({ current: items, prev: { "1": "corellia" }, next: { "1": "sullust" }, originOf: ORIGIN, now: 2000 });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ to: "sullust", updatedAt: 2000 });
  });

  it("drops a notice when its order is cleared or its TTL runs out", () => {
    const items = reconcileOrderNotices({ current: [], prev: { "1": null, "2": null }, next: { "1": "a", "2": "b" }, originOf: ORIGIN, now: 0 });
    expect(reconcileOrderNotices({ current: items, prev: { "1": "a", "2": "b" }, next: { "1": null, "2": "b" }, originOf: ORIGIN, now: 100 })).toMatchObject([{ fleetId: "2" }]);
    expect(reconcileOrderNotices({ current: items, prev: { "1": "a", "2": "b" }, next: { "1": "a", "2": "b" }, originOf: ORIGIN, now: 5000 })).toEqual([]);
  });

  it("keeps the three newest notices", () => {
    const next = { "1": "a", "2": "b", "3": "c", "4": "d" };
    const items = reconcileOrderNotices({ current: [], prev: {}, next, originOf: ORIGIN, now: 0 });
    expect(items.map((n) => n.fleetId)).toEqual(["2", "3", "4"]);
  });
});

describe("orderTargets", () => {
  it("maps living parked ships to their move target", () => {
    const lost = { ...ship("3", "hoth", "endor"), destroyed: true };
    expect(orderTargets([ship("1", "naboo", "corellia"), ship("2", "kuat", null), lost])).toEqual({ "1": "corellia", "2": null });
  });
});
