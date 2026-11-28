// Leave-campaign confirmation copy for hosts, joiners, singleplayer, and finished campaigns.
import { describe, expect, it } from "vitest";
import { campaignOutcomeCopy, quitCampaignCopy } from "./battle/CampaignEnd";

describe("campaignOutcomeCopy", () => {
  it("gives victory, defeat, and spectator their own headline and result", () => {
    expect(campaignOutcomeCopy("a", "a", "Rebels")).toMatchObject({ outcome: "victory", title: "Campaign victory", result: "Victory" });
    const lost = campaignOutcomeCopy("a", "b", "Empire");
    expect(lost).toMatchObject({ outcome: "defeat", title: "Campaign defeat", result: "Defeat" });
    expect(lost.closing).toContain("Empire");
    expect(campaignOutcomeCopy(null, "b", "Empire")).toMatchObject({ outcome: "spectator", title: "Empire wins" });
  });
});

describe("quitCampaignCopy", () => {
  it("warns a hosting player how many players the dying lobby displaces", () => {
    const copy = quitCampaignCopy({ singleplayer: false, isHost: true, ended: false, displaced: 3 });
    expect(copy.detail).toContain("3 players");
    expect(copy.detail).toContain("lobby will die");
  });

  it("uses the singular for one player and drops the count for an empty lobby", () => {
    expect(quitCampaignCopy({ singleplayer: false, isHost: true, ended: false, displaced: 1 }).detail).toContain("1 player ");
    expect(quitCampaignCopy({ singleplayer: false, isHost: true, ended: false, displaced: 0 }).detail).not.toContain("displaced");
  });

  it("tells singleplayer and joiners their progress or seat is kept", () => {
    expect(quitCampaignCopy({ singleplayer: true, isHost: true, ended: false, displaced: 0 }).detail).toContain("saved");
    expect(quitCampaignCopy({ singleplayer: false, isHost: false, ended: false, displaced: 0 }).detail).toContain("rejoin");
  });

  it("says the finished campaign stays saved", () => {
    expect(quitCampaignCopy({ singleplayer: true, isHost: true, ended: true, displaced: 0 }).detail).toContain("stays saved");
  });
});
