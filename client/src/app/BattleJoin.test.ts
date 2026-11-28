// BattleJoinFlow dedupe, retry, redaction, and battle exit.
import { describe, expect, it } from "vitest";
import { Result } from "true-myth";
import { BattleJoinFlow, type BattleWatch } from "./BattleJoin.js";
import type { GameWindowSettings } from "./gameWindowSettings.js";
import type { ModIdentity } from "../mods/types.js";
import { KyberLauncherPort } from "./KyberLauncherPort.js";

const PASSWORD = "s3cret-password";

class RecordingLauncher extends KyberLauncherPort {
  readonly serverIds: string[] = [];
  readonly mods: (ModIdentity[] | undefined)[] = [];
  showMainCount = 0;
  presentCount = 0;
  readonly maximizes: (boolean | undefined)[] = [];
  readonly minimizes: (boolean | undefined)[] = [];
  failTimes = 0;
  failMessage: string | null = null;

  /** Records the server id and drops the password. */
  async join(
    serverId: string,
    password: string,
    mods?: ModIdentity[],
    maximize?: boolean,
  ): Promise<Result<void, Error>> {
    this.mods.push(mods);
    this.maximizes.push(maximize);
    if (!password) return Result.err(new Error("Missing join password"));
    if (this.failMessage) return Result.err(new Error(this.failMessage));
    if (this.failTimes > 0) {
      this.failTimes -= 1;
      return Result.err(new Error(`rejected ${password}`));
    }
    this.serverIds.push(serverId);
    return Result.ok(undefined);
  }

  /** Counts a raise of the parked game. */
  override async presentGame(): Promise<Result<void, Error>> {
    this.presentCount += 1;
    return Result.ok(undefined);
  }

  /** Counts focus requests. */
  async showMainWindow(minimizeGame?: boolean): Promise<Result<void, Error>> {
    this.showMainCount += 1;
    this.minimizes.push(minimizeGame);
    return Result.ok(undefined);
  }
}

function battle(overrides: Partial<BattleWatch> = {}): BattleWatch {
  return {
    phase: "battle",
    readyBattleKey: "srv-1",
    viewerSide: "a",
    participantSides: ["a", "b"],
    ...overrides,
  };
}

function harness(options?: {
  fetchFails?: number;
  launchFails?: number;
  listenHost?: boolean;
  windowSettings?: GameWindowSettings;
}) {
  const notes: string[] = [];
  const sleeps: number[] = [];
  const launcher = new RecordingLauncher();
  launcher.failTimes = options?.launchFails ?? 0;
  let fetches = 0;
  let fetchFails = options?.fetchFails ?? 0;
  const flow = new BattleJoinFlow({
    fetchTicket: async (serverId) => {
      fetches += 1;
      if (fetchFails > 0) {
        fetchFails -= 1;
        return Result.err(new Error(`ticket failed ${PASSWORD}`));
      }
      return Result.ok({ serverId, password: PASSWORD });
    },
    launcher,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
    note: (message) => notes.push(message),
    isListenHost: () => options?.listenHost === true,
    mods: () => [{ name: "GC Plus", version: "2.4.1" }],
    windowSettings: options?.windowSettings && (() => options.windowSettings!),
  });
  return { flow, notes, sleeps, launcher, fetchCount: () => fetches };
}

describe("BattleJoinFlow", () => {
  it("joins once per kyber server id", async () => {
    const { flow, launcher, fetchCount } = harness();
    await flow.onWatch(battle());
    await flow.onWatch(battle());
    expect(flow.getState().kind).toBe("joined");
    expect(fetchCount()).toBe(1);
    expect(launcher.serverIds).toEqual(["srv-1"]);
    expect(launcher.mods).toEqual([[{ name: "GC Plus", version: "2.4.1" }]]);
  });

  it("retries a failed ticket then joins", async () => {
    const { flow, sleeps, launcher, fetchCount } = harness({ fetchFails: 2 });
    await flow.onWatch(battle());
    expect(flow.getState().kind).toBe("joined");
    expect(fetchCount()).toBe(3);
    expect(sleeps).toEqual([400, 1200]);
    expect(launcher.serverIds).toEqual(["srv-1"]);
  });

  it("never puts the password in notes or state", async () => {
    const { flow, notes } = harness({ launchFails: 4 });
    await flow.onWatch(battle());
    expect(flow.getState().kind).toBe("error");
    const visible = `${notes.join("\n")}\n${flow.getState().message ?? ""}`;
    expect(visible).not.toContain(PASSWORD);
    expect(visible).toContain("[redacted]");
  });

  it("stops at once with a clear message when server mods are missing", async () => {
    const { flow, launcher } = harness();
    launcher.failMessage = "Missing mods: Alpha (1)";
    await flow.onWatch(battle());
    expect(flow.getState().kind).toBe("error");
    expect(flow.getState().message).toContain("Alpha (1)");
    expect(launcher.mods).toHaveLength(1);
  });

  it("focuses the map and resets when the battle ends", async () => {
    const { flow, launcher, fetchCount } = harness();
    await flow.onWatch(battle());
    expect(flow.getState().kind).toBe("joined");
    await flow.onWatch(
      battle({ phase: "planning", readyBattleKey: null }),
    );
    expect(launcher.showMainCount).toBe(1);
    expect(flow.getState().kind).toBe("idle");
    await flow.onWatch(battle({ readyBattleKey: "srv-2" }));
    expect(fetchCount()).toBe(2);
    expect(launcher.serverIds).toEqual(["srv-1", "srv-2"]);
  });

  it("joins an observer on a participating side and skips a sideless seat", async () => {
    const observer = harness();
    await observer.flow.onWatch(battle({ viewerSide: "b" }));
    expect(observer.flow.getState().kind).toBe("joined");

    const sideless = harness();
    await sideless.flow.onWatch(battle({ viewerSide: null }));
    expect(sideless.flow.getState().kind).toBe("idle");
    expect(sideless.fetchCount()).toBe(0);
  });

  it("does not JoinServer when this process is the listen host", async () => {
    const { flow, launcher, fetchCount } = harness({ listenHost: true });
    await flow.onWatch(battle());
    await flow.onWatch(battle());
    expect(flow.getState().kind).toBe("joined");
    expect(fetchCount()).toBe(0);
    expect(launcher.serverIds).toEqual([]);
    expect(launcher.presentCount).toBe(1);
  });

  it("maximizes on battle start and minimizes on battle end by default", async () => {
    const { flow, launcher } = harness();
    await flow.onWatch(battle());
    await flow.onWatch(battle({ phase: "planning", readyBattleKey: null }));
    expect(launcher.maximizes).toEqual([true]);
    expect(launcher.minimizes).toEqual([true]);
  });

  it("leaves the game window alone when both choices are off", async () => {
    const windowSettings = { autoMaximize: false, autoMinimize: false };
    const joiner = harness({ windowSettings });
    await joiner.flow.onWatch(battle());
    await joiner.flow.onWatch(battle({ phase: "planning", readyBattleKey: null }));
    expect(joiner.launcher.maximizes).toEqual([false]);
    expect(joiner.launcher.minimizes).toEqual([false]);

    const host = harness({ windowSettings, listenHost: true });
    await host.flow.onWatch(battle());
    await host.flow.join();
    expect(host.flow.getState().kind).toBe("joined");
    expect(host.launcher.presentCount).toBe(0);
  });

  it("waits until a server id exists, then join() retries an error", async () => {
    const { flow, fetchCount } = harness({ fetchFails: 8 });
    await flow.onWatch(battle({ readyBattleKey: null }));
    expect(flow.getState().kind).toBe("waiting");
    await flow.onWatch(battle());
    expect(flow.getState().kind).toBe("error");
    const before = fetchCount();
    await flow.join();
    expect(fetchCount()).toBeGreaterThan(before);
  });

  it("skips ticket fetch and launcher join when skipBattles debug mode is on", async () => {
    const { flow, launcher, fetchCount } = harness();
    await flow.onWatch(battle({ skipBattles: true }));
    expect(flow.getState().kind).toBe("idle");
    expect(fetchCount()).toBe(0);
    expect(launcher.serverIds).toEqual([]);
  });
});
