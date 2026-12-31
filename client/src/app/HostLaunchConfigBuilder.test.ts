// HostLaunchConfigBuilder builds the gc-master launch config from a lobby draft.
import { describe, expect, it } from "vitest";
import { DEFAULT_GAMEPLAY } from "@shared/gameplay/schema.js";
import { HostLaunchConfigBuilder } from "./HostLaunchConfigBuilder.js";
import type { HostNetwork } from "./HostNetwork.js";
import type { LobbyDraftSnapshot } from "./LocalLobbyDraft.js";

const sampleDraft: LobbyDraftSnapshot = {
  name: "Test campaign",
  factions: { a: "rebel-alliance", b: "galactic-empire" },
  expandedMaps: true,
  galaxyId: "classic",
  maxPlayers: 12,
  battleSize: "vanilla",
  lateJoin: "auto-balance",
  allowAiReinforcements: false,
  botFillTeams: false,
  botFillCapacity: false,
  botAim: 3,
  enemyBotAim: 3,
  aiIncomePercent: 250,
  battleCheats: false,
  shopEnabled: true,
  comebackAfterLosses: 2,
  winCondition: "capital",
  mods: [],
  gameplay: { ...DEFAULT_GAMEPLAY, maxShips: 4 },
  joinPassword: "join-gate",
  network: { mode: "eos" },
};

describe("HostLaunchConfigBuilder connection", () => {
  const build = (network: HostNetwork | undefined) =>
    HostLaunchConfigBuilder.instance.build({ draft: sampleDraft, bootstrapToken: "bootstrap-token-16chars", network });

  it("binds loopback with TLS for EOS, so the relayed stream stays encrypted end to end", () => {
    const config = build({ mode: "eos" });
    expect(config.server).toMatchObject({ host: "127.0.0.1", port: 0, tls: true });
    expect("network" in config.campaign).toBe(false);
  });

  it("binds every IPv6 and IPv4 interface on the chosen port for Direct", () => {
    const config = build({ mode: "direct", port: 7650 });
    expect(config.server).toMatchObject({ host: "::", port: 7650, publicAddress: "localhost:7650" });
    expect(config.server.tls).toBeUndefined();
  });

  it("refuses a direct port outside 1024-65535", () => {
    expect(() => build({ mode: "direct", port: 80 })).toThrow(/1024/);
  });

  it("keeps singleplayer and dev hosts on plain loopback", () => {
    expect(build(undefined).server).toEqual({ host: "127.0.0.1", port: 0, publicAddress: "127.0.0.1:0", joinPassword: "join-gate" });
  });
});

describe("HostLaunchConfigBuilder", () => {
  it("builds a local launch config from the draft", () => {
    const config = HostLaunchConfigBuilder.instance.build({
      draft: sampleDraft,
      bootstrapToken: "bootstrap-token-16chars",
      publicAddress: "127.0.0.1:8000",
      port: 8000,
    });
    expect(config.campaign.name).toBe("Test campaign");
    expect(config.campaign.winCondition).toBe("capital");
    expect(config.campaign.botAim).toBe(3);
    expect(config.campaign.gameplay.maxShips).toBe(4);
    expect("joinPassword" in config.campaign).toBe(false);
    expect(config.server.joinPassword).toBe("join-gate");
    expect(config.auth.bootstrapToken).toBe("bootstrap-token-16chars");
    expect(config.hosting.mode).toBe("local");
    expect(config.kyber).toEqual({ enabled: true, maxPlayers: 64 });
  });

  it.each(["singleplayer", "coop", "pvp"] as const)("tells the server the campaign is %s", (play) => {
    const config = HostLaunchConfigBuilder.instance.build({ draft: sampleDraft, bootstrapToken: "bootstrap-token-16chars", play });
    expect(config.hosting).toEqual({ mode: "local", play });
  });

  it("starts a co-op server with the lobby's own bot fill, AI income and player cap, unlike singleplayer's fixed team", () => {
    const draft = { ...sampleDraft, botFillTeams: true, botFillCapacity: false, aiIncomePercent: 300, maxPlayers: 10 };
    const config = HostLaunchConfigBuilder.instance.build({ draft, bootstrapToken: "bootstrap-token-16chars", play: "coop", network: { mode: "eos" } });
    expect(config.campaign).toMatchObject({ botFillTeams: true, botFillCapacity: false, aiIncomePercent: 300, maxPlayers: 10 });
    expect(config.campaign.gameplay.turnSeconds).toBe(sampleDraft.gameplay.turnSeconds);
    expect(config.server).toMatchObject({ tls: true, joinPassword: "join-gate" });
  });

  it("carries draft mods into the campaign settings the server starts with", () => {
    const mods = [{ name: "GC Plus", version: "2.4.1" }];
    const config = HostLaunchConfigBuilder.instance.build({
      draft: { ...sampleDraft, mods },
      bootstrapToken: "bootstrap-token-16chars",
    });
    expect(config.campaign.mods).toEqual(mods);
  });
});

describe("loading a save before hosting", () => {
  const input = { draft: sampleDraft, bootstrapToken: "bootstrap-token-16chars" };

  it("names the save in the config only when one was picked", () => {
    expect(HostLaunchConfigBuilder.instance.build({ ...input, loadSave: "Ab12Cd34" }).loadSave).toBe("Ab12Cd34");
    expect("loadSave" in HostLaunchConfigBuilder.instance.build(input)).toBe(false);
  });
});
