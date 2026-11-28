// @vitest-environment node
// HostFlow against gc-master: the built launch config starts the server, the host logs in, and the seat is host.
import { afterEach, describe, expect, it } from "vitest";
import { Result } from "true-myth/result";
import { DEFAULT_GAMEPLAY } from "@shared/gameplay/schema.js";
import { JoinCodes } from "../net/JoinCodes.js";
import { GcMaster } from "../net/testing/GcMaster.js";
import { HostFlow } from "./HostFlow.js";
import { HostLaunchConfigBuilder } from "./HostLaunchConfigBuilder.js";
import { TEST_GALAXIES_DIR } from "../net/testing/GcMaster.js";
import { HostClaim } from "../net/HostClaim.js";
import { OpaqueJsHostClaim } from "../net/testing/OpaqueJsHostClaim.js";
import type { LobbyDraftSnapshot } from "./LocalLobbyDraft.js";
import { MasterServerHost } from "./MasterServerHost.js";
import { MasterServerPort, type BuildFreshness, type MasterServerInfo, type MasterServerStatus } from "./MasterServerPort.js";

const sampleDraft: LobbyDraftSnapshot = {
  name: "Host flow test",
  factions: { a: "rebel-alliance", b: "galactic-empire" },
  galaxyId: "classic",
  maxPlayers: 6,
  battleSize: "vanilla",
  lateJoin: "auto-balance",
  allowAiReinforcements: false,
  botFillTeams: false,
  botFillCapacity: false,
  botDifficulty: "knight",
  debugSkipBattles: false,
  winCondition: "all-planets",
  mods: [],
  gameplay: DEFAULT_GAMEPLAY,
  network: { mode: "eos" },
};

/** Spawns gc-master with the exact config JSON HostFlow built (no Tauri). */
class GcMasterPort extends MasterServerPort {
  private master: GcMaster | null = null;

  /** Starts gc-master from the launch config. */
  async start(configJson: string): Promise<Result<MasterServerInfo, string>> {
    try {
      this.master = await GcMaster.start({
        ...(JSON.parse(configJson) as Record<string, unknown>),
        galaxies: { userDir: TEST_GALAXIES_DIR },
      });
      const ready = this.master.ready;
      return Result.ok({
        port: ready.port,
        publicAddress: ready.publicAddress,
        joinCode: ready.joinCode,
        matchID: ready.matchID,
      });
    } catch (error) {
      return Result.err(error instanceof Error ? error.message : "Could not start gc-master.");
    }
  }

  /** Stops gc-master. */
  async stop(): Promise<Result<void, string>> {
    await this.master?.stop();
    this.master = null;
    return Result.ok(undefined);
  }

  /** Running state. */
  async status(): Promise<MasterServerStatus> {
    return { running: this.master !== null };
  }

  /** No exit events in tests. */
  onExited(_listener: (code: number | null) => void): () => void {
    return () => {};
  }

  /** Never stale in tests. */
  async buildFreshness(): Promise<BuildFreshness> {
    return { running: this.master !== null };
  }
}

describe.skipIf(!GcMaster.available())("HostFlow (gc-master)", () => {
  let port: GcMasterPort | undefined;

  afterEach(async () => {
    await port?.stop();
    port = undefined;
    HostClaim.resetForTests();
  });

  it("starts the server from the draft and logs the seat in as host", { timeout: 60_000 }, async () => {
    HostClaim.overrideForTests(new OpaqueJsHostClaim());
    port = new GcMasterPort();
    MasterServerHost.overrideForTests(port);

    // Singleplayer keeps the master on plain loopback; the EOS and Direct paths need the desktop shell's pin proxy.
    const result = await HostFlow.start({ ...sampleDraft }, "Tester", { singleplayer: true });
    expect(result.isOk, result.isErr ? result.error : "").toBe(true);
    if (result.isErr) return;
    const snapshot = result.value.session.getSnapshot();
    expect(snapshot.view?.settings.name).toBe("Host flow test");
    expect(snapshot.localPlayer).toMatchObject({ name: "Tester", isHost: true });
    result.value.session.dispose();
  });

  it("seats the host when the campaign has a join password", { timeout: 60_000 }, async () => {
    HostClaim.overrideForTests(new OpaqueJsHostClaim());
    port = new GcMasterPort();
    MasterServerHost.overrideForTests(port);

    const result = await HostFlow.start({ ...sampleDraft, joinPassword: "0808" }, "Tester", { singleplayer: true });
    expect(result.isOk, result.isErr ? result.error : "").toBe(true);
    if (result.isErr) return;
    expect(result.value.session.getSnapshot().localPlayer).toMatchObject({ name: "Tester", isHost: true });
    result.value.session.dispose();
  });

  it("puts the draft's mods on the campaign (the server ignores them in its starting config)", { timeout: 60_000 }, async () => {
    HostClaim.overrideForTests(new OpaqueJsHostClaim());
    port = new GcMasterPort();
    MasterServerHost.overrideForTests(port);
    const ioi = { name: "IOI - Instant Online Improvements V7.02", version: "7.02", nexusModId: 3658, nexusFileId: 34662 };

    const result = await HostFlow.start({ ...sampleDraft, mods: [ioi] }, "Tester", { singleplayer: true });
    expect(result.isOk, result.isErr ? result.error : "").toBe(true);
    if (result.isErr) return;
    const session = result.value.session;
    await expect
      .poll(() => session.getSnapshot().view?.settings.mods.map((mod) => mod.name))
      .toEqual([ioi.name]);
    session.dispose();
  });

  it("starts an EOS-relay master on loopback with TLS, so the relayed stream can be pinned", { timeout: 60_000 }, async () => {
    const config = HostLaunchConfigBuilder.instance.build({
      draft: { ...sampleDraft, network: { mode: "eos" } },
      bootstrapToken: "bootstrap-token-16chars",
      network: { mode: "eos" },
    });
    const master = await GcMaster.start({ ...(config as unknown as Record<string, unknown>), galaxies: { userDir: TEST_GALAXIES_DIR } });
    try {
      expect(master.ready.bindHost).toBe("127.0.0.1");
      expect(master.ready.certFingerprint).toMatch(/^[a-f0-9]{64}$/);
      const code = JoinCodes.instance.formatEos({
        peer: "0002a1b2c3d4e5f60718293a4b5c6d7e",
        matchID: master.ready.matchID,
        fingerprint: master.ready.certFingerprint ?? "",
      });
      expect(code).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
    } finally {
      await master.stop();
    }
  });
});
