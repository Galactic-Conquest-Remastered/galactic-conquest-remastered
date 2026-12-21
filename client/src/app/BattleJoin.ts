// Auto-joins the Kyber match for every eligible seat once the server id is published.
import { useEffect, useState } from "react";
import { Result } from "true-myth";
import { isDevMockQuery } from "../galaxy/model/devMock.js";
import { isMissingModsError, missingModsJoinMessage } from "../mods/launchMods.js";
import { localLaunchModList } from "../mods/localLaunchMods.js";
import type { ModIdentity } from "../mods/types.js";
import type { Side } from "../net/wire/primitives.js";
import type { CampaignView } from "../net/wire/view.js";
import { BattleJoinTicket } from "../net/BattleJoinTicket.js";
import { CommandErrorText } from "../net/CommandErrorText.js";
import type { ConquestSessionPort } from "../net/ConquestSessionPort.js";
import { useConquestSession } from "../net/hooks/ConquestProvider.js";
import { useCampaignView } from "../net/hooks/useCampaignView.js";
import { useConquestStatus } from "../net/hooks/useConquestStatus.js";
import {
  EmptyKyberIdentity,
  FakeKyberLauncher,
  KyberIdentityPort,
  KyberLauncherPort,
  TauriKyberIdentity,
  TauriKyberLauncher,
  type KyberIdentityInfo,
} from "./KyberLauncherPort.js";
import { DEFAULT_GAME_WINDOW_SETTINGS, getGameWindowSettings, type GameWindowSettings } from "./gameWindowSettings.js";
import { ListenHost } from "./ListenHost.js";

export type BattleJoinState = {
  kind: "idle" | "waiting" | "joining" | "joined" | "error";
  message?: string;
};

export type BattleWatch = {
  phase: string | null;
  /** Key of the battle whose server is joinable (history count and planet), or null while none is ready. */
  readyBattleKey: string | null;
  viewerSide: Side | null;
  participantSides: Side[];
  skipBattles?: boolean;
};

type Ticket = { serverId: string; password: string };

export type BattleJoinDeps = {
  fetchTicket: (serverId: string) => Promise<Result<Ticket, Error>>;
  launcher: KyberLauncherPort;
  sleep: (ms: number) => Promise<void>;
  note: (message: string) => void;
  /** This process is the listen server, so it must not call JoinServer. */
  isListenHost?: () => boolean;
  /** Restarts the hosted battle server when the listen host's Battlefront is no longer running. */
  restartBattle?: () => Promise<Result<void, Error>>;
  /** Server mod list passed to the game on join. */
  mods?: () => ModIdentity[];
  /** Whether the game window may be moved by itself; both on when omitted. */
  windowSettings?: () => GameWindowSettings;
};

const RETRY_DELAYS_MS = [400, 1200, 3000];

/** Decides when this seat joins, retries, and leaves a Kyber battle. */
export class BattleJoinFlow {
  private state: BattleJoinState = { kind: "idle" };
  private pendingServerId: string | null = null;
  private activeServerId: string | null = null;
  private restartingServerId: string | null = null;
  private generation = 0;

  constructor(private readonly deps: BattleJoinDeps) {}

  /** Latest join status. */
  getState(): BattleJoinState {
    return this.state;
  }

  /** Projects the view's battle chip and the local seat into the fields the flow needs. */
  static watchFrom(view: CampaignView | undefined, viewerSide: Side | null | undefined): BattleWatch {
    const battle = view?.battle;
    const live = battle !== undefined && battle.kind !== "idle" && battle.kind !== "ended";
    return {
      phase: view?.phase ?? null,
      readyBattleKey: battle?.kind === "ready" ? `${battle.historyCount}:${battle.planet ?? ""}` : null,
      viewerSide: viewerSide ?? null,
      participantSides: live && battle.attacker && battle.defender ? [battle.attacker, battle.defender] : [],
      skipBattles: view?.settings.debugSkipBattles ?? false,
    };
  }

  /** True when this seat is allowed to enter the published server. */
  shouldJoin(watch: BattleWatch): boolean {
    if (watch.skipBattles) return false;
    if (!watch.readyBattleKey) return false;
    if (!watch.viewerSide) return false;
    return watch.participantSides.includes(watch.viewerSide);
  }

  /** Reacts to one snapshot. Same server id does not fetch twice. */
  async onWatch(watch: BattleWatch): Promise<BattleJoinState> {
    if (watch.skipBattles) {
      if (this.inMatch() || this.state.kind === "waiting" || this.state.kind === "error") {
        await this.finishBattle();
      }
      return this.state;
    }
    if (this.shouldJoin(watch)) {
      const serverId = watch.readyBattleKey;
      if (!serverId) return this.state;
      if (this.deps.isListenHost?.()) {
        if (this.restartingServerId === serverId) {
          return this.state;
        }
        if (this.activeServerId === serverId && this.state.kind === "joined") {
          return this.state;
        }
        this.pendingServerId = serverId;
        this.activeServerId = serverId;
        this.setState({ kind: "joined" });
        if (this.windowSettings().autoMaximize) await this.deps.launcher.presentGame(true);
        return this.state;
      }
      if (this.activeServerId === serverId && this.state.kind === "joined") {
        return this.state;
      }
      if (
        this.pendingServerId === serverId &&
        (this.state.kind === "joining" || this.state.kind === "error")
      ) {
        return this.state;
      }
      await this.attemptJoin(serverId);
      return this.state;
    }
    if (watch.phase === "battle" && this.sideEligible(watch) && !watch.readyBattleKey) {
      this.restartingServerId = null;
      if (this.inMatch()) await this.finishBattle();
      this.setState({ kind: "waiting" });
      return this.state;
    }
    if (this.inMatch() || this.state.kind === "waiting" || this.state.kind === "error") {
      await this.finishBattle();
    }
    return this.state;
  }

  /** Retries the current server after an error, forces a rejoin when joined, or restarts a closed host battle. */
  async join(): Promise<void> {
    const serverId = this.pendingServerId;
    if (!serverId) {
      this.setState({ kind: "error", message: "No battle to join." });
      return;
    }
    if (this.deps.isListenHost?.()) {
      if (this.restartingServerId === serverId) return;
      const gen = this.generation;
      const presented = await this.deps.launcher.presentGame(this.windowSettings().autoMaximize);
      if (gen !== this.generation) return;
      if (presented.isErr) {
        this.setState({ kind: "error", message: this.redact(presented.error.message, "") });
        return;
      }
      if (presented.value) {
        this.activeServerId = serverId;
        this.setState({ kind: "joined" });
        return;
      }
      if (!this.deps.restartBattle) {
        this.setState({ kind: "error", message: "Battlefront is not running." });
        return;
      }
      this.restartingServerId = serverId;
      this.activeServerId = null;
      this.setState({ kind: "waiting" });
      const restarted = await this.deps.restartBattle();
      if (gen !== this.generation) return;
      if (restarted.isErr) {
        this.restartingServerId = null;
        this.setState({ kind: "error", message: this.redact(restarted.error.message, "") });
      }
      return;
    }
    if (this.state.kind === "joining" || this.state.kind === "waiting") return;
    this.activeServerId = null;
    await this.attemptJoin(serverId);
  }

  /** Focuses our window and clears join progress. */
  async leave(): Promise<void> {
    await this.finishBattle();
  }

  /** The player's window choices, read at the moment they apply. */
  private windowSettings(): GameWindowSettings {
    return this.deps.windowSettings?.() ?? DEFAULT_GAME_WINDOW_SETTINGS;
  }

  /** Viewer side is one of the battle's sides, including a synced observer. */
  private sideEligible(watch: BattleWatch): boolean {
    if (!watch.viewerSide) return false;
    return watch.participantSides.includes(watch.viewerSide);
  }

  /** True while a join is in flight or the game was sent in. */
  private inMatch(): boolean {
    return (
      this.activeServerId != null ||
      this.state.kind === "joined" ||
      this.state.kind === "joining"
    );
  }

  /** Fetches a ticket and launches, with backoff, once per server id. */
  private async attemptJoin(serverId: string): Promise<void> {
    const gen = ++this.generation;
    this.pendingServerId = serverId;
    this.setState({ kind: "joining" });
    for (let attempt = 0; attempt <= RETRY_DELAYS_MS.length; attempt += 1) {
      if (gen !== this.generation) return;
      const ticket = await this.deps.fetchTicket(serverId);
      if (gen !== this.generation) return;
      if (ticket.isErr) {
        const message = this.redact(ticket.error.message, "");
        if (attempt === RETRY_DELAYS_MS.length) {
          this.fail(gen, message);
          return;
        }
        this.deps.note(`Join attempt ${attempt + 1} failed: ${message}`);
        await this.deps.sleep(RETRY_DELAYS_MS[attempt] ?? 0);
        continue;
      }
      const password = ticket.value.password;
      const launched = await this.deps.launcher.join(
        ticket.value.serverId,
        password,
        this.deps.mods?.(),
        this.windowSettings().autoMaximize,
      );
      if (gen !== this.generation) return;
      if (launched.isOk) {
        this.activeServerId = serverId;
        this.setState({ kind: "joined" });
        this.deps.note(`Joined Kyber server ${serverId}`);
        return;
      }
      const message = this.redact(launched.error.message, password);
      if (isMissingModsError(message)) {
        // Retrying cannot install mods: fail closed with a clear message.
        this.fail(gen, missingModsJoinMessage(message));
        return;
      }
      if (attempt === RETRY_DELAYS_MS.length) {
        this.fail(gen, message);
        return;
      }
      this.deps.note(`Join attempt ${attempt + 1} failed: ${message}`);
      await this.deps.sleep(RETRY_DELAYS_MS[attempt] ?? 0);
    }
  }

  /** Records a terminal error if this attempt was not cancelled. */
  private fail(gen: number, message: string): void {
    if (gen !== this.generation) return;
    this.deps.note(message);
    this.setState({ kind: "error", message });
  }

  /** Leaves the match, returns to the map (if auto minimize is on) and forgets the server id. */
  private async finishBattle(): Promise<void> {
    this.generation += 1;
    this.pendingServerId = null;
    this.activeServerId = null;
    this.restartingServerId = null;
    const shown = await this.deps.launcher.showMainWindow(this.windowSettings().autoMinimize);
    if (shown.isErr) this.deps.note(this.redact(shown.error.message, ""));
    this.setState({ kind: "idle" });
  }

  /** Publishes when the visible status actually changes. */
  private setState(next: BattleJoinState): void {
    if (this.state.kind === next.kind && this.state.message === next.message) return;
    this.state = next;
  }

  /** Removes a password from text that might be shown or logged. */
  private redact(message: string, password: string): string {
    if (!password) return message;
    return message.split(password).join("[redacted]");
  }
}

const runtimes = new WeakMap<ConquestSessionPort, BattleJoinRuntime>();

/** One join flow per session so duplicate hooks do not launch twice. */
class BattleJoinRuntime {
  private readonly flow: BattleJoinFlow;
  private readonly listeners = new Set<(state: BattleJoinState) => void>();
  private identitySent = false;

  constructor(mock: boolean, session: ConquestSessionPort) {
    const launcher = mock || !TauriKyberLauncher.available()
      ? new FakeKyberLauncher()
      : TauriKyberLauncher.instance;
    this.flow = new BattleJoinFlow({
      fetchTicket: (serverId) =>
        mock
          ? Promise.resolve(Result.ok({ serverId, password: "mock" }))
          : fetchLiveTicket(session),
      launcher,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      note: () => {},
      isListenHost: () => ListenHost.instance.isActive(),
      restartBattle: () => restartLiveBattle(session),
      mods: () => localLaunchModList(session.getSnapshot().view),
      windowSettings: getGameWindowSettings,
    });
  }

  /** Subscribes to status changes. */
  subscribe(listener: (state: BattleJoinState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Current status. */
  getState(): BattleJoinState {
    return this.flow.getState();
  }

  /** Forwards a snapshot into the flow and notifies listeners. */
  async onWatch(watch: BattleWatch): Promise<void> {
    await this.flow.onWatch(watch);
    this.publish();
  }

  /** Manual retry. */
  async join(): Promise<void> {
    await this.flow.join();
    this.publish();
  }

  /** Manual return to the map. */
  async leave(): Promise<void> {
    await this.flow.leave();
    this.publish();
  }

  /** Sends setKyberIdentity once when both fields exist. */
  async reportIdentity(reader: KyberIdentityPort, session: ConquestSessionPort): Promise<void> {
    if (this.identitySent) return;
    this.identitySent = true;
    const read = await reader.read();
    if (read.isErr) {
      this.identitySent = false;
      return;
    }
    const info: KyberIdentityInfo = read.value;
    if (!info.kyberUserId || !info.personaName) {
      this.identitySent = false;
      return;
    }
    const sent = await session.commands.setKyberIdentity(info.kyberUserId, info.personaName);
    // A refused identity only loses match stats; one that never reached the server is sent again on the next watch.
    if (sent.isErr && sent.error.kind !== "rejected") this.identitySent = false;
  }

  /** Pushes the latest state to hooks. */
  private publish(): void {
    const state = this.flow.getState();
    for (const listener of this.listeners) listener(state);
  }
}

/** Runtime for this session, created on first use. */
function runtimeFor(session: ConquestSessionPort): BattleJoinRuntime {
  let runtime = runtimes.get(session);
  if (!runtime) {
    runtime = new BattleJoinRuntime(isDevMockQuery(), session);
    runtimes.set(session, runtime);
  }
  return runtime;
}

/** Live ticket for the session's own seat. The password stays inside the Result. */
async function fetchLiveTicket(session: ConquestSessionPort): Promise<Result<Ticket, Error>> {
  const seat = session.seat();
  if (!seat) return Result.err(new Error("No campaign session to join from."));
  return BattleJoinTicket.fetch(seat);
}

/** Asks gc-master to restart the hosted battle server when Battlefront is closed. */
async function restartLiveBattle(session: ConquestSessionPort): Promise<Result<void, Error>> {
  const sent = await session.commands.retryBattleServer();
  if (sent.isOk) return Result.ok(undefined);
  return Result.err(new Error(CommandErrorText.instance.of(sent.error)));
}

/** Join status for the active session, including automatic enter and leave; `enabled` false watches nothing. */
export function useBattleJoin(enabled = true): {
  state: BattleJoinState;
  join: () => Promise<void>;
  leave: () => Promise<void>;
} {
  const session = useConquestSession();
  const view = useCampaignView();
  const { localPlayer } = useConquestStatus();
  const runtime = session ? runtimeFor(session) : null;
  const [state, setState] = useState<BattleJoinState>(
    runtime?.getState() ?? { kind: "idle" },
  );

  useEffect(() => {
    if (!runtime) return;
    setState(runtime.getState());
    return runtime.subscribe(setState);
  }, [runtime]);

  useEffect(() => {
    if (!runtime) return;
    const watch = BattleJoinFlow.watchFrom(enabled ? view : undefined, localPlayer?.side);
    void runtime.onWatch(watch);
  }, [runtime, view, localPlayer?.side, enabled]);

  useEffect(() => {
    if (!session || !runtime) return;
    const reader = isDevMockQuery()
      ? new EmptyKyberIdentity()
      : TauriKyberIdentity.instance;
    void runtime.reportIdentity(reader, session);
  }, [session, runtime]);

  return {
    state,
    join: async () => {
      await runtime?.join();
    },
    leave: async () => {
      await runtime?.leave();
    },
  };
}

/** Mounts auto-join under the live ConquestProvider; off while the player still waits in the lobby. */
export function BattleJoinHost({ enabled = true }: { enabled?: boolean }) {
  useBattleJoin(enabled);
  return null;
}
