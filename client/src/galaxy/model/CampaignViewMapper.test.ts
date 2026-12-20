// Campaign tab mapping over Rust-generated views: owned bonuses, records, scoreboard order, and roster.
import { describe, expect, it } from "vitest";
import { CampaignViewMapper } from "./CampaignViewMapper.js";
import { fixtureView } from "./testing/fixtureViews.js";

describe("CampaignViewMapper", () => {
  it("lists bonuses on worlds the viewer's side owns", async () => {
    const campaign = CampaignViewMapper.instance.map(await fixtureView());
    expect(campaign.activeBonuses).toContainEqual({ key: "sullust:0", label: "Battle income", source: "Sullust", value: "+15%" });
    expect(campaign.activeBonuses).toContainEqual({ key: "naboo:0", label: "Ewok Hunter unlock", source: "Naboo", value: "Shop" });
    expect(campaign.activeBonuses.some((row) => row.source === "Corellia")).toBe(false);
  });

  it("reads credits, ownership, and commander from the view", async () => {
    const campaign = CampaignViewMapper.instance.map(await fixtureView());
    expect(campaign).toMatchObject({ sideCredits: 2490, planetsOwned: 7, commanderName: "Dev_Rebel", isCommander: true });
    expect(campaign.canCallElection).toBe(false);
    const nonCommander = CampaignViewMapper.instance.map(await fixtureView("view-planning-seat2"));
    expect(nonCommander.isCommander).toBe(false);
    expect(nonCommander.canCallElection).toBe(true);
  });

  it("formats the viewer's record from the server standings", async () => {
    const record = CampaignViewMapper.instance.map(await fixtureView()).personalRecord;
    expect(record).toMatchObject({ gcRank: 1, totalRanked: 4, teamRank: 1, teamSize: 3, eliminations: 18, deaths: 3, kd: "6.00" });
    expect(record.timePlayed).toBe("14m 02s");
  });

  it("orders the scoreboard by rank", async () => {
    const campaign = CampaignViewMapper.instance.map(await fixtureView());
    expect(campaign.scoreboard.map((row) => row.name)).toEqual(["Dev_Rebel", "Wedge_A", "Dev_Empire", "Porkins_R"]);
    expect(campaign.roster.find((row) => row.you)?.commander).toBe(true);
  });

  it("gives a spectator no side data", async () => {
    const campaign = CampaignViewMapper.instance.map(await fixtureView("view-planning-spectator"));
    expect(campaign.activeBonuses).toEqual([]);
    expect(campaign.sideCredits).toBe(0);
    expect(campaign.canCallElection).toBe(false);
  });

  it("marks battlefrontPlus when Battlefront+ is in the campaign mods", async () => {
    const plain = await fixtureView();
    expect(CampaignViewMapper.instance.map(plain).battlefrontPlus).toBe(false);
    const bfPlus = {
      ...plain,
      settings: { ...plain.settings, mods: [{ name: "Battlefront Plus", version: "11.2.6" }] },
    };
    expect(CampaignViewMapper.instance.map(bfPlus).battlefrontPlus).toBe(true);
  });
});
