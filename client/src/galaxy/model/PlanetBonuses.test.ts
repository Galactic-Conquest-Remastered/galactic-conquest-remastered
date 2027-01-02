// Planet bonus rows: titles, faction marks, and which rows survive with the shop off.
import { describe, expect, it } from "vitest";
import { EventLog } from "../../net/EventLog.js";
import { CampaignViewMapper } from "./CampaignViewMapper.js";
import { GalaxyViewMapper } from "./GalaxyViewMapper.js";
import { bonusMarkSide, planetBonusLabel } from "./PlanetBonuses.js";
import { fixtureView } from "./testing/fixtureViews.js";
import type { GalaxyViewState } from "./types.js";

const factions: GalaxyViewState["factions"] = {
  a: { id: "rebel-alliance", name: "Rebel Alliance", shipCost: 0 },
  b: { id: "galactic-empire", name: "Galactic Empire", shipCost: 0 },
};
const rebels = ["rebel-alliance"];
const trooper = (side: "rebel" | "empire") => ({ type: "grant", itemId: `${side}-rocket-trooper`, itemName: "Rocket Trooper", qty: 2, inPacks: false }) as const;

describe("planet bonus rows", () => {
  it("prefixes a unit name both sides field, scoped or not", () => {
    expect(planetBonusLabel({ ...trooper("rebel"), factions: rebels }, factions)).toBe("Rebel Rocket Trooper");
    expect(planetBonusLabel(trooper("empire"), factions)).toBe("Imperial Rocket Trooper");
    expect(bonusMarkSide({ ...trooper("rebel"), factions: rebels }, factions)).toBeNull();
  });

  it("leaves a unit only one side fields as its name", () => {
    const bonus = { type: "unlock", itemId: "rebel-wookiee-warrior", itemName: "Wookiee Warrior", free: false, factions: rebels } as const;
    expect(planetBonusLabel(bonus, factions)).toBe("Wookiee Warrior");
    expect(bonusMarkSide(bonus, factions)).toBeNull();
  });

  it("marks a one-sided world bonus or shared upgrade", () => {
    expect(bonusMarkSide({ type: "battle-income", percent: 25, credits: 0, factions: rebels }, factions)).toBe("a");
    const upgrade = { type: "shop-discount", itemId: "star-unlocks", itemName: "Star card unlocks", percent: 20 } as const;
    expect(bonusMarkSide({ ...upgrade, factions: ["galactic-empire"] }, factions)).toBe("b");
    expect(bonusMarkSide(upgrade, factions)).toBeNull();
  });

  it("drops shop item rows from the card and the campaign tab when the shop is off", async () => {
    const view = await fixtureView();
    const off = { ...view, settings: { ...view.settings, shopEnabled: false } };
    const types = (shown: typeof view) =>
      GalaxyViewMapper.instance.map({ view: shown, events: EventLog.empty() }).planets.flatMap((planet) => planet.bonuses.map((bonus) => bonus.type));
    expect(types(view)).toContain("unlock");
    expect(types(off)).toContain("battle-income");
    expect(types(off).filter((type) => ["shop-discount", "unlock", "grant", "recruitment-center"].includes(type))).toEqual([]);
    const tab = CampaignViewMapper.instance.map(off).activeBonuses.map((row) => row.label);
    expect(tab).toContain("Battle income");
    expect(tab).not.toContain("Ewok Hunter unlock");
  });
});
