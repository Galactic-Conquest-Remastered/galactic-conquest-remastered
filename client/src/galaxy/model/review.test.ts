// Galaxy view-model checks from the 2026-11-25 review: the decided behavior, so they fail until the fixes land.
import { describe, expect, it } from "vitest";
import { CampaignViewMapper } from "./CampaignViewMapper.js";
import { ElectionViewMapper } from "./ElectionViewMapper.js";
import { closedBallot } from "./electionNotices.js";
import { fixtureView } from "./testing/fixtureViews.js";

describe("review: campaign tab counts", () => {
  it("never shows more planets owned than there are planets to own", async () => {
    const view = await fixtureView();
    const side = view.you!.side!;
    const owned = view.planets.filter((planet) => planet.owner === side);
    const fortress = owned[0]!;
    const changed = {
      ...view,
      planets: view.planets.map((planet) => (planet.id === fortress.id ? { ...planet, capturable: false } : planet)),
      ownership: { ...view.ownership, [side]: owned.length },
    };
    const campaign = CampaignViewMapper.instance.map(changed);
    expect(campaign.planetsOwned, "owned counts a world the total leaves out").toBeLessThanOrEqual(campaign.planetsTotal);
  });
});

describe("review: election result notice", () => {
  it("does not say the commander kept office when a different player with the same name won", async () => {
    const ballot = await fixtureView("view-ballot");
    const closed = await fixtureView("view-ballot-closed");
    const before = ElectionViewMapper.instance.map(ballot.election!, "a", ballot.serverTime);
    const after = ElectionViewMapper.instance.map(closed.election!, "a", closed.serverTime);
    const twin = {
      ...after,
      commanderName: "Porkins_R",
      commanderPlayerId: "1",
      lastResult: { winnerName: "Porkins_R", winnerPlayerId: "3", quorumMet: true },
    } as typeof after;
    const outcome = closedBallot(before, twin, before.ballotEndsAtMs);
    expect(outcome?.keepsOffice, "a namesake's win read as the commander keeping office").toBe(false);
  });
});
