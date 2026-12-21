// The HUD aggregate: the Shop tab follows the shop flag and is gone for a Battlefront+ campaign.
import { describe, expect, it } from "vitest";
import { GalaxyAggregateMapper } from "./GalaxyAggregateMapper.js";
import { EventLog } from "../../net/EventLog.js";
import { fixtureView } from "./testing/fixtureViews.js";

describe("GalaxyAggregateMapper shop tab", () => {
  /** Maps the fixture view with `mods` and the shop flag set. */
  async function shopEnabled(mods: { name: string; version: string }[], flag: boolean): Promise<boolean> {
    const view = await fixtureView();
    const next = { ...view, settings: { ...view.settings, shopEnabled: flag, mods } };
    return GalaxyAggregateMapper.instance.map({ view: next, events: EventLog.empty(), nowMs: 0 }).shopEnabled;
  }

  it("shows the tab when the shop is on and the mods are not Battlefront+", async () => {
    expect(await shopEnabled([], true)).toBe(true);
    expect(await shopEnabled([{ name: "IOI", version: "7.02" }], true)).toBe(true);
  });

  it("hides the tab when the host turned the shop off", async () => {
    expect(await shopEnabled([], false)).toBe(false);
  });

  it("hides the tab for a Battlefront+ campaign even when its saved flag says on", async () => {
    expect(await shopEnabled([{ name: "Battlefront Plus", version: "11.2.6" }], true)).toBe(false);
  });
});
