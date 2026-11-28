// Subscribable session snapshot (latest view, version, recent events, chat, link) for useSyncExternalStore hooks.
import type { CampaignView } from "./wire/view.js";
import type { Role, Side } from "./wire/primitives.js";
import { ChatHistory } from "./ChatHistory.js";
import { EventLog } from "./EventLog.js";
import type { LocalConnectionHealth } from "./LinkHealth.js";

export type { LocalConnectionHealth };

export type ConquestConnectionStatus = "connecting" | "connected" | "disconnected";

/** The viewer's own seat, including observers (side null). */
export type LocalPlayerView = {
  playerID: string;
  name: string;
  role: Role;
  side: Side | null;
  connected: boolean;
  isHost: boolean;
  isCommander: boolean;
};

export type ConquestSnapshot = {
  status: ConquestConnectionStatus;
  /** The latest view; undefined until the first snapshot. */
  view: CampaignView | undefined;
  /** State version of `view`. */
  version: number;
  playerID: string;
  /** This seat in `view`; undefined when the seat is not on the roster. */
  localPlayer: LocalPlayerView | undefined;
  /** This seat's own link quality. */
  localConnection?: LocalConnectionHealth;
  /** Recent events with their arrival numbers. */
  events: EventLog;
  /** Chat lines this seat may read, and the last refusal of its own line. */
  chat: ChatHistory;
  /** Why the server closed the session for good (`removed`, `ended`, ...), else null. */
  closedReason: string | null;
};

/** Holds the latest ConquestSnapshot and notifies React subscribers. */
export class ConquestSessionStore {
  private snapshot: ConquestSnapshot;
  private readonly listeners = new Set<() => void>();

  constructor(playerID: string) {
    this.snapshot = {
      status: "connecting",
      view: undefined,
      version: 0,
      playerID,
      localPlayer: undefined,
      events: EventLog.empty(),
      chat: ChatHistory.empty(),
      closedReason: null,
    };
  }

  /** Returns the latest snapshot (useSyncExternalStore). */
  getSnapshot(): ConquestSnapshot {
    return this.snapshot;
  }

  /** Registers a listener; returns unsubscribe. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Merges `change` into the snapshot and notifies subscribers. */
  update(change: Partial<ConquestSnapshot>): void {
    const next = { ...this.snapshot, ...change };
    if (change.view) next.localPlayer = ConquestSessionStore.localPlayer(change.view);
    this.snapshot = next;
    for (const listener of [...this.listeners]) listener();
  }

  /** The viewer's own seat from a view. */
  static localPlayer(view: CampaignView): LocalPlayerView | undefined {
    const you = view.you;
    if (!you) return undefined;
    const row = view.players.find((player) => player.id === you.id);
    return {
      playerID: you.id,
      name: you.name,
      role: you.role,
      side: you.side,
      connected: row?.connected ?? false,
      isHost: you.isHost,
      isCommander: you.isCommander,
    };
  }
}
