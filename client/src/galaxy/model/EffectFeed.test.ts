// Ledger lines from events: the viewer side only, with signed credits or lost spawns and readable labels.
import { describe, expect, it } from "vitest";
import { EventLog } from "../../net/EventLog.js";
import { EffectFeed } from "./EffectFeed.js";

const names: Record<string, string> = { corellia: "Corellia", kuat: "Kuat", moncala: "Mon Cala" };
const planetName = (id: string) => names[id] ?? id;

describe("EffectFeed.ledgerChanges", () => {
  it("lists the viewer side's income and spending in arrival order", () => {
    const purchase = { item: "rebel-rocket-trooper", name: "Rocket Trooper", qty: 5, price: 350, exhausted: false };
    const log = EventLog.empty()
      .append(1, [{ type: "itemBought", side: "a", purchase }], 0, 0)
      .append(2, [{ type: "shipBuilt", side: "a", ship: "2", planet: "moncala", price: 2700 }], 0, 0)
      .append(
        3,
        [
          { type: "creditsEarned", side: "a", amount: 980, source: "captured", planet: "corellia" },
          { type: "creditsEarned", side: "b", amount: 300, source: "defended", planet: "kuat" },
          { type: "creditsEarned", side: "a", amount: 240, source: "attackLost", planet: "kuat" },
          { type: "creditsEarned", side: "a", amount: 150, source: "trade", planet: null },
        ],
        0,
        0,
      );
    expect(EffectFeed.instance.ledgerChanges(log, "a", planetName)).toEqual([
      { seq: 1, kind: "spend", amount: -350, label: "Rocket Trooper ×5" },
      { seq: 2, kind: "spend", amount: -2700, label: "Ship at Mon Cala" },
      { seq: 3, kind: "income", amount: 980, label: "Captured Corellia", planetId: "corellia" },
      { seq: 5, kind: "income", amount: 240, label: "Lost battle at Kuat", planetId: "kuat" },
      { seq: 6, kind: "income", amount: 150, label: "Trade hubs" },
    ]);
  });

  it("lists the viewer side's players' and bots' battle losses apart", () => {
    const loss = { type: "stockLost", item: "rebel-rocket-trooper", name: "Rocket Trooper" } as const;
    const log = EventLog.empty().append(
      1,
      [
        { ...loss, side: "a", owner: "players", count: 5 },
        { ...loss, side: "a", owner: "bots", count: 6 },
        { ...loss, side: "b", owner: "players", count: 2 },
      ],
      0,
      0,
    );
    expect(EffectFeed.instance.ledgerChanges(log, "a", planetName)).toEqual([
      { seq: 1, kind: "lost", count: 5, label: "Rocket Trooper" },
      { seq: 2, kind: "lost", count: 6, label: "Rocket Trooper (Bots)" },
    ]);
  });
});
