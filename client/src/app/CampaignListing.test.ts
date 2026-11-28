// Lobby browser logic: text search, running time, join codes, and the listing a host's view produces.
import { describe, expect, it } from "vitest";
import { WireFixtures } from "../net/wire/WireFixtures.js";
import { JoinCodes } from "../net/JoinCodes.js";
import { CampaignListing, filterListings, mockListings, runningFor } from "./CampaignListing.js";
import { parseHostNetwork } from "./HostNetwork.js";
import { listingFromView } from "./ListingPublisher.js";

const NOW = 1_795_000_000;

describe("filterListings", () => {
  const listed = mockListings(NOW);

  it("matches every word against name and factions, ignoring case", () => {
    expect(filterListings(listed, "  ").length).toBe(listed.length);
    expect(filterListings(listed, "first order").map((row) => row.name)).toEqual([
      "Outer Rim skirmish",
      "Sequel trilogy night",
    ]);
    expect(filterListings(listed, "KASHYYYK republic").map((row) => row.name)).toEqual(["Kashyyyk liberation"]);
    expect(filterListings(listed, "nothing like this")).toEqual([]);
  });
});

describe("runningFor", () => {
  it("reads minutes, then hours and padded minutes", () => {
    expect(runningFor(NOW, NOW + 30)).toBe("<1m");
    expect(runningFor(NOW, NOW + 14 * 60)).toBe("14m");
    expect(runningFor(NOW, NOW + 2 * 3600 + 5 * 60)).toBe("2h 05m");
    expect(runningFor(NOW + 60, NOW)).toBe("<1m");
  });
});

describe("CampaignListing.joinCode", () => {
  it("builds the eos: code the join flow already understands", () => {
    const campaign = mockListings(NOW)[0]!;
    const code = CampaignListing.joinCode(campaign);
    expect(JoinCodes.instance.parseEos(code)).toEqual({
      ok: true,
      value: { peer: campaign.host, matchID: campaign.matchID, fingerprint: campaign.fingerprint },
    });
  });
});

describe("listingFromView", () => {
  it("describes the lobby: names, planet count, connected players, and the lobby phase", async () => {
    const view = await WireFixtures.instance.view("view-lobby-host");
    const listing = listingFromView(view, { matchID: "abcd1234", fingerprint: "cd".repeat(32), password: true, startedAt: NOW });
    expect(listing).toMatchObject({
      name: view.settings.name,
      factionA: view.factions.a.name,
      factionB: view.factions.b.name,
      planets: view.galaxy.planets.length,
      players: view.players.filter((player) => player.connected).length,
      maxPlayers: view.settings.maxPlayers,
      inProgress: false,
      password: true,
      startedAt: NOW,
    });
  });
});

describe("parseHostNetwork", () => {
  it("keeps the public flag and defaults old saves to a private EOS relay", () => {
    expect(parseHostNetwork({ mode: "eos", public: true })).toEqual({ mode: "eos", public: true });
    expect(parseHostNetwork({ mode: "eos" })).toEqual({ mode: "eos" });
    expect(parseHostNetwork(undefined)).toEqual({ mode: "eos" });
  });
});
