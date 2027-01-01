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

/** A Map-backed localStorage, as this test environment has none. */
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, String(value)),
  };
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
    vi.unstubAllGlobals();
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
    expect(onJoin).toHaveBeenCalledWith({ name: "Outer Rim", joinCode: CampaignListing.joinCode(SAMPLE) });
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

  it("stars a public row without joining it, and lists it under Starred", async () => {
    vi.stubGlobal("localStorage", memoryStorage());
    const onJoin = vi.fn();
    await act(async () => {
      root.render(createElement(LobbyBrowserScreen, { onJoin, joining: false }));
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => host.querySelector<HTMLButtonElement>(".lbx-star")?.click());
    expect(onJoin).not.toHaveBeenCalled();

    const starredTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent === "Starred");
    await act(async () => starredTab?.click());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    const row = host.querySelector<HTMLButtonElement>(".lbx-row");
    expect(row?.textContent).toContain("Outer Rim");
    // The listing shows its host is up, so the row joins.
    await act(async () => row?.click());
    expect(onJoin).toHaveBeenCalledWith({ name: "Outer Rim", joinCode: CampaignListing.joinCode(SAMPLE) });

    // Unstarring keeps the row, so a slip can be undone.
    await act(async () => host.querySelector<HTMLButtonElement>(".lbx-star")?.click());
    expect(host.querySelectorAll(".lbx-row")).toHaveLength(1);
    expect(host.querySelector(".lbx-star")?.getAttribute("aria-pressed")).toBe("false");
  });

  it("does not count a listing with another certificate as the starred campaign", async () => {
    vi.stubGlobal("localStorage", memoryStorage());
    localStorage.setItem(
      "battlefront.conquest.starred",
      JSON.stringify([{ matchID: SAMPLE.matchID, fingerprint: "cd".repeat(32), name: "Mine", play: "pvp", factionA: "Rebel Alliance", factionB: "Galactic Empire" }]),
    );
    await act(async () => {
      root.render(createElement(LobbyBrowserScreen, { onJoin: vi.fn(), joining: false }));
    });
    const starredTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent === "Starred");
    await act(async () => starredTab?.click());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(host.querySelector(".lbx-row")?.textContent).toContain("Offline");
  });

  it("shows an unlisted starred campaign as offline without contacting anyone", async () => {
    vi.stubGlobal("localStorage", memoryStorage());
    localStorage.setItem(
      "battlefront.conquest.starred",
      JSON.stringify([{ matchID: "unlisted1", fingerprint: null, name: "Old run", play: "pvp", factionA: "Rebel Alliance", factionB: "Galactic Empire" }]),
    );
    const request = vi.fn();
    const socket = vi.fn();
    vi.stubGlobal("fetch", request);
    vi.stubGlobal("WebSocket", socket);
    const onJoin = vi.fn();
    await act(async () => {
      root.render(createElement(LobbyBrowserScreen, { onJoin, joining: false }));
    });
    const starredTab = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((tab) => tab.textContent === "Starred");
    await act(async () => starredTab?.click());
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const row = host.querySelector<HTMLButtonElement>(".lbx-row");
    expect(row?.textContent).toContain("Offline");
    await act(async () => row?.click());
    expect(onJoin).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(socket).not.toHaveBeenCalled();
  });
});
