// The screens that differ by mode: the Co-op/PvP pick, the save list labels, and co-op's settings and lobby.
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Play } from "@shared/game/play.js";
import type { PersistedSession } from "../net/SessionStore.js";
import { SessionCatalog } from "../app/SessionCatalog.js";
import { CampaignSettingsScreen } from "./CampaignSettingsScreen.js";
import { HostChoiceScreen, MultiplayerChoiceScreen } from "./HostChoiceScreen.js";
import { HostSelectScreen } from "./HostSelectScreen.js";
import { LobbyScreen } from "./LobbyScreen.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

// Renders one screen into the test container.
async function show(element: ReactElement): Promise<HTMLDivElement> {
  await act(async () => root.render(element));
  return host;
}

// The text of every element `selector` matches.
function texts(selector: string): string[] {
  return [...host.querySelectorAll(selector)].map((node) => node.textContent?.trim() ?? "");
}

// A hosted save of mode `play`.
async function save(id: string, play: Play): Promise<void> {
  const persist: PersistedSession = {
    joinCode: "",
    serverOrigin: "http://127.0.0.1:1",
    matchID: id,
    playerID: "0",
    credentials: "secret",
    displayName: `Campaign ${id}`,
    savedAt: 1,
  };
  await SessionCatalog.instance.recordConnected({ persist, role: "host", play });
}

beforeAll(async () => {
  vi.spyOn(SessionCatalog.prototype as unknown as { fetchInfo: () => Promise<undefined> }, "fetchInfo").mockResolvedValue(undefined);
  await save("duel", "pvp");
  await save("solo", "singleplayer");
});

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("choosing a multiplayer mode", () => {
  it("offers Co-op and PvP", async () => {
    await show(createElement(MultiplayerChoiceScreen, { onBack: () => {}, onPick: () => {} }));
    expect(texts(".hc-card h2")).toEqual(["Co-op", "PvP"]);
  });

  it.each([
    ["coop", "You have no Co-op saves", true],
    ["pvp", "1 saved", false],
  ] as const)("counts only %s saves on Host existing", async (play, note, disabled) => {
    await show(createElement(HostChoiceScreen, { play, onBack: () => {}, onExisting: () => {}, onNew: () => {} }));
    const existing = [...host.querySelectorAll<HTMLButtonElement>(".hc-card")][1]!;
    expect(existing.disabled).toBe(disabled);
    expect(existing.textContent).toContain(note);
  });
});

describe("saved campaign cards", () => {
  it("labels every save with its mode", async () => {
    await save("team", "coop");
    await show(createElement(HostSelectScreen, { mode: "manage", onBack: () => {} }));
    const labels = Object.fromEntries(
      [...host.querySelectorAll(".hs-row")].map((row) => [
        row.querySelector(".hs-row-name")!.textContent,
        row.querySelector(".hs-row-mode")!.textContent,
      ]),
    );
    expect(labels).toEqual({ "Campaign duel": "PvP", "Campaign solo": "Singleplayer", "Campaign team": "Co-op" });
  });

  it("lists only the saves of the mode being hosted", async () => {
    await show(createElement(HostSelectScreen, { mode: "coop", onBack: () => {} }));
    expect(texts(".hs-row-name")).toEqual(["Campaign team"]);
  });
});

describe("campaign settings by mode", () => {
  // The setting rows' labels for a new campaign of mode `play`.
  async function rows(play: Play): Promise<string[]> {
    await show(
      createElement(CampaignSettingsScreen, { mode: "create", play, campaignName: "Test", onBack: () => {}, onConfirm: () => {} }),
    );
    return texts(".cs-st > span");
  }

  it("gives co-op the multiplayer rows plus AI income, without late joiners or battle size", async () => {
    const labels = await rows("coop");
    expect(labels).toEqual(expect.arrayContaining(["Bot fill", "AI income", "Max players", "Join password"]));
    expect(labels).not.toContain("Late joiners");
    expect(labels).not.toContain("Battle size");
  });

  it("keeps PvP's late joiners and has no AI income", async () => {
    const labels = await rows("pvp");
    expect(labels).toEqual(expect.arrayContaining(["Bot fill", "Max players", "Late joiners"]));
    expect(labels).not.toContain("AI income");
  });

  it("keeps singleplayer's battle size and no lobby rows", async () => {
    const labels = await rows("singleplayer");
    expect(labels).toEqual(expect.arrayContaining(["AI income", "Battle size"]));
    expect(labels).not.toContain("Max players");
    expect(labels).not.toContain("Turn timer");
  });
});

describe("the lobby", () => {
  // The lobby of mode `play` before the live view arrives.
  async function lobby(play: Play): Promise<HTMLDivElement> {
    return show(
      createElement(LobbyScreen, { role: "host", play, campaignName: "Test", gameId: "", onLeave: () => {}, onLaunch: async () => ({ isErr: false }) as never }),
    );
  }

  // The campaign panel's facts, label to value.
  function facts(): Record<string, string> {
    return Object.fromEntries(
      [...host.querySelectorAll(".lb-pn--campaign .lb-pn-kv")].map((row) => [
        row.querySelector("span")!.textContent!,
        row.querySelector("b")!.textContent!,
      ]),
    );
  }

  it.each([
    ["coop", "Co-op"],
    ["pvp", "PvP"],
    ["singleplayer", "Singleplayer"],
  ] as const)("labels a %s campaign", async (play, label) => {
    await lobby(play);
    expect(facts().Mode).toBe(label);
  });

  it("shows the AI's side card in co-op only", async () => {
    await lobby("coop");
    expect(texts(".lb-cd").filter((card) => card.includes("AI"))).toHaveLength(1);
    await lobby("pvp");
    expect(texts(".lb-cd").filter((card) => card.includes("AI"))).toHaveLength(0);
  });
});
