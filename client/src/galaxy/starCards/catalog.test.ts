// Star-card catalog rank mapping used by the shop info screen.
import { describe, expect, it } from "vitest";
import { cardTier, cardUnlocked, cardsForClass, previewCards } from "./catalog.js";

describe("star card catalog", () => {
  it("opens rank-2 cards at tier 1 and snaps higher gates down to the shop tiers", () => {
    const ranks = [0, 1, 5, 10, 20];
    const assault = cardsForClass("Assault");
    expect(assault.some((card) => cardUnlocked(card, ranks, 0))).toBe(false);
    expect(assault.filter((card) => cardUnlocked(card, ranks, 1))).toHaveLength(4);
    expect(Math.max(...assault.map((card) => cardTier(card, ranks)))).toBe(4);
  });

  it("uses one Assault art plate per shared slot", () => {
    const preview = previewCards();
    expect(preview).toHaveLength(17);
    expect(preview[0]?.art).toBe("/game-assets/shop/starcards/01.png");
    expect(preview.filter((card) => card.kind === "boost")).toHaveLength(9);
    expect(preview.filter((card) => card.kind === "ability")).toHaveLength(8);
  });
});
