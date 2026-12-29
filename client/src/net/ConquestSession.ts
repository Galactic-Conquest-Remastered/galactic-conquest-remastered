// Live campaign session over the Rust server's WebSocket: latest view, events, link health, and typed commands.
import { Result } from "true-myth/result";
import { CampaignCommands } from "./CampaignCommands.js";
import { ChatHistory } from "./ChatHistory.js";
import { CampaignSocket, type SocketEvent } from "./CampaignSocket.js";
import { ConquestApi } from "./ConquestApi.js";
import { ConquestSessionPort, type SeatAuth } from "./ConquestSessionPort.js";
import { ConquestSessionStore, type ConquestSnapshot } from "./ConquestSessionStore.js";
import type { EventLog } from "./EventLog.js";
import { ServerClock } from "./ServerClock.js";
import { SessionStore } from "./SessionStore.js";
import { BrowserWebSocket, campaignSocketUrl, type WebSocketPort } from "./WebSocketPort.js";
import type { ChatChannel } from "./wire/chat.js";
import type { SaveAction, SaveList } from "./wire/http.js";
import type { ServerMsg } from "./wire/messages.js";
import { OUTDATED } from "./version.js";

export type ConquestConnectOptions = {
  serverUrl: string;
  matchID: string;
  playerID: string;
  credentials: string;
  displayName: string;
  joinCode?: string;
  sockets?: WebSocketPort;
  /** Longest wait for the first view before opening fails. */
  firstViewTimeoutMs?: number;
};

/** Wait for the first snapshot; the server answers within a round trip unless it is down. */
const FIRST_VIEW_TIMEOUT_MS = 15_000;

/** Readable text for a close before the first view. */
const OPEN_FAILURES: Record<string, string> = {
  unauthorized: "The campaign server refused this seat (it left, was removed, or its credentials are wrong).",
  removed: "You were removed from the campaign.",
  ended: "The campaign has ended.",
  shutdown: "The campaign server shut down.",
  "client-outdated": OUTDATED.client.detail,
  "host-outdated": OUTDATED.host.detail,
};

/** One seat connected to one campaign. */
export class ConquestSession extends ConquestSessionPort {
  /** True when `open` failed because the server no longer has the seat (it left or was removed). */
  static refusedSeat(error: string): boolean {
    return error === OPEN_FAILURES.unauthorized || error === OPEN_FAILURES.removed;
  }

  private readonly store: ConquestSessionStore;
  private readonly socket: CampaignSocket;
  private readonly commandSenders: CampaignCommands;
  private readonly auth: SeatAuth;
  private pongSeen = false;
  /** Version of the newest snapshot or events frame applied; older frames are stale and dropped. */
  private newestVersion = -1;
  /** Event log with the frames still waiting for their snapshot; null when none wait. */
  private pendingEvents: EventLog | null = null;
  /** True from a new socket's `welcome` until its first chat frame, which then replaces the held chat: a
   * restarted server may have lost its newest lines and reuse their numbers. */
  private chatFromScratch = false;

  private constructor(opts: ConquestConnectOptions) {
    super();
    const origin = opts.serverUrl.replace(/\/+$/, "");
    this.auth = { origin, matchID: opts.matchID, playerID: opts.playerID, credentials: opts.credentials };
    this.store = new ConquestSessionStore(opts.playerID);
    this.socket = new CampaignSocket(
      { url: campaignSocketUrl(origin, opts.matchID), playerId: opts.playerID, credentials: opts.credentials },
      opts.sockets ?? BrowserWebSocket.instance,
    );
    this.commandSenders = new CampaignCommands(this.socket);
    this.socket.subscribe((event) => this.apply(event));
  }

  /** Connects, waits for the first view, and saves the seat for resume. */
  static async open(opts: ConquestConnectOptions): Promise<Result<ConquestSession, string>> {
    const session = new ConquestSession(opts);
    session.socket.start();
    const ready = await session.firstView(opts.firstViewTimeoutMs ?? FIRST_VIEW_TIMEOUT_MS);
    if (ready.isErr) {
      session.dispose();
      return Result.err(ready.error);
    }
    SessionStore.instance.save({
      joinCode: opts.joinCode,
      serverOrigin: session.auth.origin,
      matchID: opts.matchID,
      playerID: opts.playerID,
      credentials: opts.credentials,
      displayName: opts.displayName,
      savedAt: Date.now(),
    });
    return Result.ok(session);
  }

  /** Typed command senders for this seat. */
  get commands(): CampaignCommands {
    return this.commandSenders;
  }

  /** Sends a chat line; false while offline. */
  say(channel: ChatChannel, text: string): boolean {
    return this.socket.say(channel, text);
  }

  /** Latest snapshot for hooks. */
  getSnapshot(): ConquestSnapshot {
    return this.store.getSnapshot();
  }

  /** Registers a React external-store listener. */
  subscribe(listener: () => void): () => void {
    return this.store.subscribe(listener);
  }

  /** This seat's in-memory credentials for the HTTP seat routes. */
  seat(): SeatAuth {
    return this.auth;
  }

  /** Lists or changes the campaign's saves over the seat route; the error is the server's own wording. */
  async saves(action: SaveAction): Promise<Result<SaveList, string>> {
    const { origin, matchID, playerID, credentials } = this.auth;
    const result = await ConquestApi.forOrigin(origin).saves(matchID, { playerID, credentials, action });
    return result.isOk ? Result.ok(result.value) : Result.err(result.error.error.message);
  }

  /** Closes the socket for good. */
  dispose(): void {
    this.socket.stop();
  }

  /** Resolves once the first view arrives, or with why the socket closed or timed out. */
  private firstView(timeoutMs: number): Promise<Result<void, string>> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(Result.err("Timed out connecting to the campaign server.")), timeoutMs);
      const finish = (result: Result<void, string>) => {
        clearTimeout(timer);
        unsubscribe();
        resolve(result);
      };
      const unsubscribe = this.store.subscribe(() => {
        const snap = this.store.getSnapshot();
        if (snap.view) finish(Result.ok(undefined));
        else if (snap.closedReason) finish(Result.err(OPEN_FAILURES[snap.closedReason] ?? "Could not connect to the campaign."));
      });
    });
  }

  /** Folds one socket event into the snapshot. */
  private apply(event: SocketEvent): void {
    switch (event.kind) {
      case "message":
        this.applyMessage(event.message);
        return;
      case "link": {
        const status = event.health.status === "disconnected" ? "connecting" : this.store.getSnapshot().view ? "connected" : "connecting";
        this.store.update({ localConnection: event.health, status });
        return;
      }
      case "pong":
        this.pongSeen = true;
        ServerClock.instance.noteServerNow(event.serverTime + event.rttMs / 2);
        return;
      case "closed":
        this.store.update({ status: "disconnected", closedReason: event.reason });
        return;
    }
  }

  /** Applies a snapshot or an events frame, dropping one older than the newest already applied on this
   * socket. A new socket's `welcome` starts over, since a restarted server may be behind its last save.
   * The server sends a change's events, then its snapshot: the events wait for that snapshot and both
   * publish in one update, so the map never animates new events over the old view (a battle's blast
   * without its result record queued no result gate, and the banner fell behind later moves). */
  private applyMessage(message: ServerMsg): void {
    if (message.type === "welcome") {
      this.newestVersion = -1;
      this.pendingEvents = null;
      this.chatFromScratch = true;
    }
    if (message.type === "chat" || message.type === "chatRefused") {
      this.applyChat(message);
      return;
    }
    if (message.type !== "snapshot" && message.type !== "events") return;
    if (message.version < this.newestVersion) return;
    this.newestVersion = message.version;
    if (message.type === "snapshot") {
      if (!this.pongSeen) ServerClock.instance.noteServerNow(message.view.serverTime);
      const events = this.pendingEvents;
      this.pendingEvents = null;
      this.store.update({ view: message.view, version: message.version, status: "connected", ...(events ? { events } : {}) });
    } else if (message.type === "events") {
      this.pendingEvents = (this.pendingEvents ?? this.store.getSnapshot().events).append(
        message.version,
        message.events,
        message.playbackMs,
        ServerClock.instance.nowMs(),
      );
    }
  }

  /** Adds chat lines, or notes that the server refused this seat's last line. */
  private applyChat(message: Extract<ServerMsg, { type: "chat" | "chatRefused" }>): void {
    if (message.type === "chatRefused") {
      this.store.update({ chat: this.store.getSnapshot().chat.refused(message.reason, Date.now()) });
      return;
    }
    const base = this.chatFromScratch ? ChatHistory.empty() : this.store.getSnapshot().chat;
    this.chatFromScratch = false;
    this.store.update({ chat: base.merge(message.lines) });
  }
}
