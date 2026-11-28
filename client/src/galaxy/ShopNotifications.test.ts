// Tests left-edge stacked shop notification reducer (max 3, 5s TTL, live votes, non-commander buys).
import { describe, expect, it } from "vitest";
import { reconcileShopNotices, type ShopNoticeItem } from "./ShopNotifications.js";

const META = new Map([
  ["trooper", { itemId: "trooper", itemName: "Clone Trooper", votes: 0 }],
  ["commando", { itemId: "commando", itemName: "Clone Commando", votes: 0 }],
  ["arc", { itemId: "arc", itemName: "ARC Trooper", votes: 0 }],
  ["gun-tier", { itemId: "gun-tier", itemName: "Weapon Tier", tierLabel: "I", votes: 0 }],
]);

describe("reconcileShopNotices", () => {
  it("lowers the count on a visible vote card when a vote is revoked and never spawns one for it", () => {
    const visible: ShopNoticeItem[] = [
      { key: "vote:trooper", kind: "vote", itemId: "trooper", itemName: "Clone Trooper", count: 2, createdAt: 1000, updatedAt: 1000 },
    ];
    const lowered = reconcileShopNotices({
      current: visible,
      prevVotes: { trooper: 2 },
      nextVotes: { trooper: 1 },
      meta: META,
      newEvents: [],
      isCommander: false,
      now: 2000,
    });
    expect(lowered).toEqual([{ ...visible[0], count: 1, updatedAt: 2000 }]);

    const unseen = reconcileShopNotices({
      current: [],
      prevVotes: { commando: 2 },
      nextVotes: { commando: 1 },
      meta: META,
      newEvents: [],
      isCommander: false,
      now: 2000,
    });
    expect(unseen).toEqual([]);
  });

  it("spawns vote notification on increase, live updates count, and refreshes 5s TTL", () => {
    let items: ShopNoticeItem[] = [];
    items = reconcileShopNotices({
      current: items,
      prevVotes: {},
      nextVotes: { trooper: 1 },
      meta: META,
      newEvents: [],
      isCommander: true,
      now: 1000,
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "vote", itemId: "trooper", count: 1, updatedAt: 1000 });

    items = reconcileShopNotices({
      current: items,
      prevVotes: { trooper: 1 },
      nextVotes: { trooper: 3 },
      meta: META,
      newEvents: [],
      isCommander: true,
      now: 4000,
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: "vote", itemId: "trooper", count: 3, updatedAt: 4000 });

    // Still present 4s after update (would be expired from original 1000ms without refresh).
    items = reconcileShopNotices({
      current: items,
      prevVotes: { trooper: 3 },
      nextVotes: { trooper: 3 },
      meta: META,
      newEvents: [],
      isCommander: true,
      now: 8000,
    });
    expect(items).toHaveLength(1);

    // Expires 5s after last update.
    items = reconcileShopNotices({
      current: items,
      prevVotes: { trooper: 3 },
      nextVotes: { trooper: 3 },
      meta: META,
      newEvents: [],
      isCommander: true,
      now: 9000,
    });
    expect(items).toHaveLength(0);
  });

  it("drops vote notification immediately when votes return to 0", () => {
    let items = reconcileShopNotices({
      current: [],
      prevVotes: {},
      nextVotes: { trooper: 1 },
      meta: META,
      newEvents: [],
      isCommander: false,
      now: 1000,
    });
    items = reconcileShopNotices({
      current: items,
      prevVotes: { trooper: 1 },
      nextVotes: {},
      meta: META,
      newEvents: [],
      isCommander: false,
      now: 2000,
    });
    expect(items).toHaveLength(0);
  });

  it("shows commander buy notifications only to non-commanders and removes exhausted vote notices", () => {
    let voteItems = reconcileShopNotices({
      current: [],
      prevVotes: {},
      nextVotes: { commando: 2, trooper: 1 },
      meta: META,
      newEvents: [],
      isCommander: false,
      now: 1000,
    });
    expect(voteItems).toHaveLength(2);

    // Non-exhausted buy (count-mode trooper) keeps trooper vote card and adds buy notice for non-commander.
    voteItems = reconcileShopNotices({
      current: voteItems,
      prevVotes: { commando: 2, trooper: 1 },
      nextVotes: { commando: 2, trooper: 1 },
      meta: META,
      newEvents: [
        {
          seq: 1,
          itemId: "trooper",
          itemName: "Clone Trooper",
          qty: 2,
          price: 100,
          exhaustedForRound: false,
        },
      ],
      isCommander: false,
      now: 2000,
    });
    expect(voteItems.map((n) => `${n.kind}:${n.itemId}`)).toEqual([
      "vote:commando",
      "vote:trooper",
      "buy:trooper",
    ]);

    // Exhausted buy (unlock-forever commando) clears matching vote notice immediately.
    const nextNonCmdr = reconcileShopNotices({
      current: voteItems,
      prevVotes: { commando: 2, trooper: 1 },
      nextVotes: { trooper: 1 },
      meta: META,
      newEvents: [
        {
          seq: 2,
          itemId: "commando",
          itemName: "Clone Commando",
          price: 500,
          exhaustedForRound: true,
        },
      ],
      isCommander: false,
      now: 2500,
    });
    expect(nextNonCmdr.some((n) => n.kind === "vote" && n.itemId === "commando")).toBe(false);
    expect(nextNonCmdr.some((n) => n.kind === "buy" && n.itemId === "commando")).toBe(true);

    // Commander does NOT receive buy notifications, only sees vote removals.
    const cmdrResult = reconcileShopNotices({
      current: [
        {
          key: "vote:commando",
          kind: "vote",
          itemId: "commando",
          itemName: "Clone Commando",
          count: 2,
          createdAt: 1000,
          updatedAt: 1000,
        },
      ],
      prevVotes: { commando: 2 },
      nextVotes: {},
      meta: META,
      newEvents: [
        {
          seq: 2,
          itemId: "commando",
          itemName: "Clone Commando",
          price: 500,
          exhaustedForRound: true,
        },
      ],
      isCommander: true,
      now: 2000,
    });
    expect(cmdrResult).toHaveLength(0);
  });

  it("keeps the 3 most recently updated notifications even when an older vote is refreshed", () => {
    let items = reconcileShopNotices({
      current: [],
      prevVotes: {},
      nextVotes: { trooper: 1, commando: 1, arc: 1 },
      meta: META,
      newEvents: [],
      isCommander: true,
      now: 1000,
    });
    // Refresh index 0 (`trooper`) at t=2000, then spawn a 4th item (`gun-tier`) at t=2000.
    items = reconcileShopNotices({
      current: items,
      prevVotes: { trooper: 1, commando: 1, arc: 1 },
      nextVotes: { trooper: 2, commando: 1, arc: 1, "gun-tier": 1 },
      meta: META,
      newEvents: [],
      isCommander: true,
      now: 2000,
    });
    expect(items).toHaveLength(3);
    // `commando` (index 1, idle since t=1000) should be evicted instead of refreshed `trooper`.
    expect(items.map((n) => n.itemId)).toEqual(["trooper", "arc", "gun-tier"]);
  });

  it("formats star-level tier labels without 'Tier ' and prefixes plain tier numbers", () => {
    const meta = new Map([
      ["star-level", { itemId: "star-level", itemName: "Star card level", tierLabel: "Uncommon", votes: 0 }],
      ["gun-tier", { itemId: "gun-tier", itemName: "Gun tier", tierLabel: "Tier 1", votes: 0 }],
    ]);
    const items = reconcileShopNotices({
      current: [],
      prevVotes: {},
      nextVotes: { "star-level": 1 },
      meta,
      newEvents: [
        { seq: 1, itemId: "star-level", itemName: "Star card level", tierLabel: "Uncommon", price: 160, exhaustedForRound: true },
        { seq: 2, itemId: "gun-tier", itemName: "Gun tier", tierLabel: "1", price: 300, exhaustedForRound: true },
      ],
      isCommander: false,
      now: 1000,
    });
    expect(items.find((n) => n.itemId === "star-level")?.tierLabel).toBe("Uncommon");
    expect(items.find((n) => n.itemId === "gun-tier")?.tierLabel).toBe("Tier 1");
  });
});
