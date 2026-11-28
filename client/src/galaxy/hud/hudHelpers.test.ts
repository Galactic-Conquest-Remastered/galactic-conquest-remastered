// Vitest coverage for galaxy HUD pure helpers.
import { describe, expect, it } from "vitest";
import { ServerClock } from "../../net/ServerClock.js";
import { ShopAffordability } from "./ShopAffordability.js";
import { ShopArtLookup } from "./ShopArtLookup.js";

describe("ShopArtLookup", () => {
  it("returns known art for shipped ids and undefined for unknown", () => {
    const lookup = ShopArtLookup.instance;
    expect(lookup.hasKnownArt("vader")).toBe(true);
    expect(lookup.portraitUrl("vader")).toContain("/shop/fullbody/");
    expect(
      lookup.portraitUrl("empire-rocket-trooper"),
    ).toContain("empire-rocket-trooper");
    expect(
      lookup.portraitUrl("first-order-jet-trooper"),
    ).toContain("first-order-jet-trooper");
    expect(
      lookup.portraitUrl("cis-rocket-trooper"),
    ).toContain("cis-rocket-trooper");
    expect(lookup.portraitUrl("gun-tier")).toContain("/shop/upgrades/gun-tier");
    expect(lookup.portraitUrl("star-level")).toContain("/shop/upgrades/star-level");
    expect(lookup.portraitUrl("star-unlocks")).toContain("/shop/upgrades/star-unlocks");
    expect(lookup.portraitUrl("gun-attachments")).toContain("/shop/upgrades/gun-attachments");
    expect(lookup.hasKnownArt("custom-faction-unit-99")).toBe(false);
    expect(lookup.portraitUrl("custom-faction-unit-99")).toBeUndefined();
  });
});

describe("ShopAffordability", () => {
  const player = {
    playerID: "0",
    name: "Test",
    role: "player" as const,
    side: "a" as const,
    connected: true,
    isHost: false,
    isCommander: false,
  };

  it("blocks observers, commanders, and non-planning phases from voting", () => {
    const guard = ShopAffordability.instance;
    expect(
      guard.canVote({
        phase: "planning",
        localPlayer: { ...player, role: "observer", side: null },
        isCommander: false,
      }).ok,
    ).toBe(false);
    expect(
      guard.canVote({
        phase: "planning",
        localPlayer: player,
        isCommander: true,
      }).ok,
    ).toBe(false);
    expect(
      guard.canVote({
        phase: "battle",
        localPlayer: player,
        isCommander: false,
      }).ok,
    ).toBe(false);
  });

  it("blocks voting while planet-locked or finished, allows active teammates", () => {
    const guard = ShopAffordability.instance;
    expect(
      guard.canVote({
        phase: "planning",
        localPlayer: player,
        isCommander: false,
        lockPlanet: "Naboo",
      }),
    ).toEqual({ ok: false, reason: "Conquer Naboo to unlock this." });
    expect(
      guard.canVote({
        phase: "planning",
        localPlayer: player,
        isCommander: false,
        finished: true,
      }).ok,
    ).toBe(false);
    expect(
      guard.canVote({
        phase: "planning",
        localPlayer: player,
        isCommander: false,
      }),
    ).toEqual({ ok: true });
  });

  it("allows commander buys only when team treasury covers price", () => {
    const guard = ShopAffordability.instance;
    expect(
      guard.canBuy({
        phase: "planning",
        localPlayer: player,
        isCommander: false,
        teamCredits: 500,
        price: 100,
      }).ok,
    ).toBe(false);
    expect(
      guard.canBuy({
        phase: "planning",
        localPlayer: player,
        isCommander: true,
        teamCredits: 50,
        price: 100,
      }).ok,
    ).toBe(false);
    expect(
      guard.canBuy({
        phase: "planning",
        localPlayer: player,
        isCommander: true,
        teamCredits: 200,
        price: 100,
      }),
    ).toEqual({ ok: true });
  });
});

describe("ServerClock", () => {
  it("counts down to a deadline using skew correction", () => {
    const clock = ServerClock.instance;
    const fakeNow = 1_000_000;
    clock.noteServerNow(fakeNow);
    const deadline = fakeNow + 5_500;
    expect(clock.secondsUntil(deadline)).toBe(6);
    expect(clock.secondsUntil(deadline - 6_000)).toBe(0);
  });
});
