// Campaigns listed by app 0.1.1 keep their bot aim and AI income when this app loads their saved settings.
import { describe, expect, it } from "vitest";
import { LocalLobbyDraft } from "./LocalLobbyDraft.js";

/** The settings keys app 0.1.1 stored for a campaign that this app retired. */
type Retired = { botDifficulty: "padawan" | "knight" | "master"; cruelAi: boolean };

/** Loads a 0.1.1 catalog row's saved settings into the draft, as Resume does. */
function resumed(retired: Retired) {
  const saved = { name: "Old campaign", galaxyId: "classic-galaxy", shopEnabled: true, ...retired };
  LocalLobbyDraft.instance.loadFromCampaignSettings(saved);
  return LocalLobbyDraft.instance.getSnapshot();
}

describe("settings saved by app 0.1.1", () => {
  it.each([
    { botDifficulty: "padawan", botAim: 4 },
    { botDifficulty: "knight", botAim: 3 },
    { botDifficulty: "master", botAim: 2 },
  ] as const)("keeps $botDifficulty bots at aim $botAim", ({ botDifficulty, botAim }) => {
    expect(resumed({ botDifficulty, cruelAi: false })).toMatchObject({ botAim, enemyBotAim: botAim });
  });

  it("gives the enemy's bots the one bot aim a later save kept, and keeps both of a save with two", () => {
    LocalLobbyDraft.instance.loadFromCampaignSettings({ name: "Old campaign", botAim: 1 });
    expect(LocalLobbyDraft.instance.getSnapshot()).toMatchObject({ botAim: 1, enemyBotAim: 1 });

    LocalLobbyDraft.instance.loadFromCampaignSettings({ name: "Campaign", botAim: 1, enemyBotAim: 5 });
    expect(LocalLobbyDraft.instance.getSnapshot()).toMatchObject({ botAim: 1, enemyBotAim: 5 });
  });

  it("keeps the AI income Cruel AI gave, and the usual AI income without it", () => {
    expect(resumed({ botDifficulty: "knight", cruelAi: true }).aiIncomePercent).toBe(350);
    expect(resumed({ botDifficulty: "knight", cruelAi: false }).aiIncomePercent).toBe(200);
  });

  it("keeps the old skip-battles flag as battle cheats", () => {
    const saved = { name: "Old campaign", debugSkipBattles: true };
    LocalLobbyDraft.instance.loadFromCampaignSettings(saved);

    expect(LocalLobbyDraft.instance.getSnapshot().battleCheats).toBe(true);
    expect(LocalLobbyDraft.instance.getSnapshot()).not.toHaveProperty("debugSkipBattles");
  });

  it("drops the retired keys", () => {
    const draft = resumed({ botDifficulty: "master", cruelAi: true });

    expect(draft).not.toHaveProperty("botDifficulty");
    expect(draft).not.toHaveProperty("cruelAi");
  });
});
