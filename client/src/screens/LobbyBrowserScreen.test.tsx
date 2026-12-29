// LobbyBrowserScreen checks: rows open the join dialog, focus previews a row, and the detail pane has no Join campaign button.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Result } from "true-myth";
import { CampaignListing, ListingPort, type ListedCampaign } from "../app/CampaignListing.js";
import { LobbyBrowserScreen } from "./LobbyBrowserScreen.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE: ListedCampaign = {
  host: "0".repeat(32),
  name: "Outer Rim",
  factionA: "Rebel Alliance",
  factionB: "Galactic Empire",
  planets: 13,
  players: 2,
  maxPlayers: 40,
  startedAt: Math.floor(Date.now() / 1000) - 120,
  inProgress: false,
  password: false,
  matchID: "mock1abcd",
  fingerprint: "ab".repeat(32),
  play: "coop",
};

class FakeListingPort extends ListingPort {
  publish = vi.fn(() => Promise.resolve(Result.ok(undefined)));
  remove = vi.fn(() => Promise.resolve());
  search = vi.fn(() => Promise.resolve(Result.ok([SAMPLE])));
  available = vi.fn(() => Promise.resolve(true));
}

describe("LobbyBrowserScreen", () => {
  let root: Root;
  let host: HTMLDivElement;

  beforeEach(() => {
    CampaignListing.overrideForTests(new FakeListingPort());
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(() => {
    CampaignListing.overrideForTests(undefined);
    act(() => root.unmount());
    host.remove();
  });

  it("joins only by clicking a row and omits the Join campaign button in the detail pane", async () => {
    const onJoin = vi.fn();
    await act(async () => {
      root.render(createElement(LobbyBrowserScreen, { onJoin, joining: false }));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const detail = host.querySelector(".lbx-detail");
    expect(detail).not.toBeNull();
    expect(detail?.querySelector("button")).toBeNull();
    expect(host.textContent).not.toContain("Join campaign");

    const row = host.querySelector<HTMLButtonElement>(".lbx-row");
    expect(row).not.toBeNull();
    await act(async () => row?.click());
    expect(onJoin).toHaveBeenCalledWith(SAMPLE);
  });

  it("describes the focused row without joining it", async () => {
    const second = { ...SAMPLE, host: "1".repeat(32), name: "Core Worlds", matchID: "mock2abcd" };
    const port = new FakeListingPort();
    port.search = vi.fn(() => Promise.resolve(Result.ok([SAMPLE, second])));
    CampaignListing.overrideForTests(port);
    const onJoin = vi.fn();
    await act(async () => {
      root.render(createElement(LobbyBrowserScreen, { onJoin, joining: false }));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(host.querySelector(".lbx-title")?.textContent).toBe("Outer Rim");
    await act(async () => host.querySelectorAll<HTMLButtonElement>(".lbx-row")[1].focus());
    expect(host.querySelector(".lbx-title")?.textContent).toBe("Core Worlds");
    expect(onJoin).not.toHaveBeenCalled();
  });
});
