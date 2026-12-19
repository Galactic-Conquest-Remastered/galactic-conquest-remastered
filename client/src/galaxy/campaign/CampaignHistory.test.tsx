// History subtab checks: standard campaigns show Upgrades, Battlefront+ omits it.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CampaignTrendsView } from "../model/types.js";
import { CampaignHistory } from "./CampaignHistory.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TRENDS: CampaignTrendsView = {
  viewerSide: "a",
  sides: {
    a: { factionName: "Rebel Alliance", turns: [1, 2], credits: [1000, 1500], troops: [10, 14], upgrades: [0, 2] },
    b: { factionName: "Galactic Empire", turns: [1, 2], credits: [900, 1200], troops: [8, 12], upgrades: [1, 1] },
  },
};

describe("CampaignHistory", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  /** Returns the labels of the metric buttons currently rendered. */
  function metricLabels(): string[] {
    return [...host.querySelectorAll(".gx-graph-pick--metric button")].map((b) => b.textContent ?? "");
  }

  it("shows Credits, Troops, and Upgrades for standard campaigns", async () => {
    await act(async () => root.render(createElement(CampaignHistory, { trends: TRENDS })));
    expect(metricLabels()).toEqual(["Credits", "Troops", "Upgrades"]);
  });

  it("hides Upgrades and falls back to Credits in Battlefront+ campaigns", async () => {
    await act(async () => root.render(createElement(CampaignHistory, { trends: TRENDS, battlefrontPlus: false })));
    const upgradesButton = [...host.querySelectorAll<HTMLButtonElement>(".gx-graph-pick--metric button")].find(
      (button) => button.textContent === "Upgrades",
    );
    await act(async () => upgradesButton?.click());
    expect(host.querySelector(".gx-graph-name")?.textContent).toBe("Upgrades");

    await act(async () => root.render(createElement(CampaignHistory, { trends: TRENDS, battlefrontPlus: true })));
    expect(metricLabels()).toEqual(["Credits", "Troops"]);
    expect(host.querySelector(".gx-graph-name")?.textContent).toBe("Credits");
  });
});
