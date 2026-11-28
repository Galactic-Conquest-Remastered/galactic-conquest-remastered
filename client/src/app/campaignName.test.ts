import { describe, expect, it } from "vitest";
import { isCampaignNameTaken, nextUniqueCampaignName } from "./campaignName.js";
import { ShippedCatalog } from "./ShippedCatalog.js";

describe("campaignName", () => {
  it("detects existing campaign names case-insensitively and ignores blanks", () => {
    const existing = ["New campaign", "Friday GC"];
    expect(isCampaignNameTaken("new campaign", existing)).toBe(true);
    expect(isCampaignNameTaken("  FRIDAY GC  ", existing)).toBe(true);
    expect(isCampaignNameTaken("Saturday GC", existing)).toBe(false);
    expect(isCampaignNameTaken("   ", existing)).toBe(false);
  });

  it("increments default campaign names past collisions", () => {
    expect(nextUniqueCampaignName([])).toBe("New campaign");
    expect(nextUniqueCampaignName(["New campaign"])).toBe("New campaign 2");
    expect(nextUniqueCampaignName(["new campaign", "New campaign 2", "New campaign 4"])).toBe(
      "New campaign 3",
    );
  });

  it("rejects invalid galaxy JSON cleanly in ShippedCatalog.importGalaxyJson", async () => {
    const badJson = await ShippedCatalog.instance.importGalaxyJson("{not json");
    expect(badJson.ok).toBe(false);
    const badSchema = await ShippedCatalog.instance.importGalaxyJson(JSON.stringify({ id: "x" }));
    expect(badSchema.ok).toBe(false);
  });
});
