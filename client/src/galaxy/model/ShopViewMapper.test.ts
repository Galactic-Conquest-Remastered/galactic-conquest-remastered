// Shop mapping over Rust-generated views: tabs, cards, ladders, votes, and buy toasts from events.
import { describe, expect, it } from "vitest";
import { EventLog } from "../../net/EventLog.js";
import { ShopViewMapper } from "./ShopViewMapper.js";
import { fixtureView } from "./testing/fixtureViews.js";

describe("ShopViewMapper", () => {
  it("groups rows into the server's category tabs in order", async () => {
    const wire = (await fixtureView()).shop!;
    const shop = ShopViewMapper.instance.map(wire, EventLog.empty());
    expect(shop.categories.map((tab) => tab.id)).toEqual(["reinforcements", "vehicles", "heroes", "upgrades"]);
    const row = wire.items.find((item) => item.kind === "unit" && item.id === "rebel-rocket-trooper");
    expect(shop.cardsByCategory.reinforcements?.find((card) => card.id === "rebel-rocket-trooper")).toMatchObject({
      owned: row && row.kind === "unit" ? row.owned : -1,
      votes: 1,
      finished: false,
    });
    const gun = shop.upgradesByCategory.upgrades?.find((row) => row.id === "gun-tier");
    expect(gun).toMatchObject({ ownedIndex: 3, boughtThisRound: 1 });
    expect(gun?.tiers[0]?.color).toBeDefined();
  });

  it("marks the viewer's own shop vote", async () => {
    const shop = ShopViewMapper.instance.map((await fixtureView("view-planning-seat3")).shop!, EventLog.empty());
    expect(shop.myVoteItemId).toBe("yoda");
    expect(shop.cardsByCategory.heroes?.find((card) => card.id === "yoda")?.myVote).toBe(true);
  });

  it("shows only the viewer side's purchases as buy toasts", async () => {
    const view = await fixtureView();
    const purchase = { item: "gun-tier", name: "Gun tier", tierLabel: "1", price: 300, exhausted: true };
    const log = EventLog.empty()
      .append(5, [{ type: "itemBought", side: "a", purchase }], 0, view.serverTime)
      .append(6, [{ type: "itemBought", side: "b", purchase }], 0, view.serverTime);
    const shop = ShopViewMapper.instance.map(view.shop!, log);
    expect(shop.events).toEqual([
      { seq: 1, itemId: "gun-tier", itemName: "Gun tier", tierLabel: "1", price: 300, exhaustedForRound: true },
    ]);
  });
});
