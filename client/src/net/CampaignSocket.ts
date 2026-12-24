// One seat's WebSocket to a campaign: auth, ping heartbeat, typed frames, commands by request id, and reconnect.
import { Task } from "true-myth/task";
import type { ChatChannel } from "./wire/chat.js";
import type { Command } from "./wire/commands.js";
import { ServerMsgSchema, type ClientMsg, type ServerMsg } from "./wire/messages.js";
import { CommandSink } from "./CampaignCommands.js";
import { COMMANDS_PER_SECOND, FramePacer } from "./FramePacer.js";
import { LinkHealth, type LocalConnectionHealth } from "./LinkHealth.js";
import { PendingCommands, type CommandTask } from "./PendingCommands.js";
import { SOCKET_OPEN, type WebSocketLike, type WebSocketPort } from "./WebSocketPort.js";
import { PROTOCOL_VERSION, outdatedEnd } from "./version.js";

/** Where and as whom to connect. */
export type SocketTarget = {
  url: string;
  playerId: string;
  credentials: string;
};

/** What the socket reports to its owner. */
export type SocketEvent =
  | { kind: "message"; message: ServerMsg }
  | { kind: "link"; health: LocalConnectionHealth }
  | { kind: "pong"; rttMs: number; serverTime: number }
  /** The server or the owner closed the socket for good; no reconnect follows. */
  | { kind: "closed"; reason: string };

export type SocketTiming = {
  pingMs: number;
  backoffMs: readonly number[];
};

/** A heartbeat every two seconds; the server drops sockets silent for 30 s. */
const DEFAULT_TIMING: SocketTiming = { pingMs: 2_000, backoffMs: [500, 1_000, 2_000, 4_000, 8_000] };

/** Close reasons after which reconnecting cannot help: `replaced` means a newer socket of this seat took over,
 * `shutdown` that the host stopped the server on purpose, and `client-outdated` / `host-outdated` that the server
 * speaks another protocol. */
const FINAL_REASONS = new Set(["unauthorized", "removed", "ended", "replaced", "shutdown", "client-outdated", "host-outdated"]);

/** How long reconnecting goes on with no answer before the socket gives up as `unreachable` (the host vanished). */
export const GIVE_UP_MS = 120_000;

/** Keeps one authenticated socket open, reconnecting with backoff until stopped or closed by the server. */
export class CampaignSocket extends CommandSink {
  private socket: WebSocketLike | null = null;
  private welcomed = false;
  private attempt = 0;
  private finalReason: string | null = null;
  private finished = false;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the link was lost and not regained since; reconnecting gives up GIVE_UP_MS after it. */
  private lostSince: number | null = null;
  /** Request id of each queued command frame, so its ack timeout starts once the frame is actually sent. */
  private readonly queuedIds = new Map<string, number>();
  private readonly pending = new PendingCommands();
  private readonly link = new LinkHealth();
  private readonly pacer = new FramePacer((frame) => this.sendFrame(frame));
  private readonly commandPacer = new FramePacer((frame) => this.pacer.push(frame), COMMANDS_PER_SECOND);
  private readonly listeners = new Set<(event: SocketEvent) => void>();

  constructor(
    private readonly target: SocketTarget,
    private readonly sockets: WebSocketPort,
    private readonly timing: SocketTiming = DEFAULT_TIMING,
  ) {
    super();
  }

  /** Registers a listener; returns unsubscribe. */
  subscribe(listener: (event: SocketEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Opens the first connection. */
  start(): void {
    if (this.socket || this.finished) return;
    this.connect();
  }

  /** Sends a command; the Task settles on the server's ack or rejection. */
  send(command: Command): CommandTask {
    if (!this.welcomed || this.socket?.readyState !== SOCKET_OPEN) {
      return Task.reject({ kind: "offline" });
    }
    const { id, task } = this.pending.open();
    const frame = JSON.stringify({ type: "command", id, command } satisfies ClientMsg);
    this.queuedIds.set(frame, id);
    this.commandPacer.push(frame);
    return task;
  }

  /** Sends a chat line; false when the socket is not ready. The server answers with a chat or chatRefused frame. */
  say(channel: ChatChannel, text: string): boolean {
    if (!this.welcomed || this.socket?.readyState !== SOCKET_OPEN) return false;
    this.write({ type: "chat", channel, text });
    return true;
  }

  /** Closes for good. */
  stop(): void {
    this.finish("stopped");
  }

  /** Dials the server and sends the auth frame once open. */
  private connect(): void {
    const socket = this.sockets.open(this.target.url);
    this.socket = socket;
    this.welcomed = false;
    this.resetPacing();
    socket.onopen = () => this.write({ type: "auth", playerId: this.target.playerId, credentials: this.target.credentials });
    socket.onmessage = (event) => this.receive(event.data);
    socket.onclose = () => this.dropped(socket);
    socket.onerror = () => socket.close();
  }

  /** Parses and routes one server frame. */
  private receive(data: unknown): void {
    const parsed = typeof data === "string" ? ServerMsgSchema.safeParse(safeJson(data)) : null;
    if (!parsed?.success) {
      console.warn("[net] dropped an unreadable server frame", parsed?.error.message);
      return;
    }
    const message = parsed.data;
    if (message.type === "welcome" && message.protocolVersion !== undefined && message.protocolVersion !== PROTOCOL_VERSION) {
      this.finish(`${outdatedEnd(message.protocolVersion)}-outdated`);
      return;
    }
    if (message.type === "welcome") this.welcome();
    else if (message.type === "ack") this.pending.ack(message.id);
    else if (message.type === "rejected") this.pending.reject(message.id, message.reason);
    else if (message.type === "pong") this.pong(message.sent, message.serverTime);
    else if (message.type === "closed") this.serverClosed(message.reason);
    this.emit({ kind: "message", message });
  }

  /** Auth succeeded: reset backoff and start the heartbeat. */
  private welcome(): void {
    this.welcomed = true;
    this.attempt = 0;
    this.lostSince = null;
    this.link.noteSocket(true, Date.now());
    this.emitLink();
    this.stopPing();
    this.pingTimer = setInterval(() => this.ping(), this.timing.pingMs);
    this.ping();
  }

  /** Sends a heartbeat with the last round trip and refreshes the local link state; queued frames keep the link busy instead. */
  private ping(): void {
    if (this.pacer.waiting === 0) this.write({ type: "ping", sent: Date.now(), rttMs: this.link.lastRtt });
    this.emitLink();
  }

  /** Records a round trip and the server clock. */
  private pong(sent: number, serverTime: number): void {
    const now = Date.now();
    this.link.notePong(now - sent, now);
    this.emit({ kind: "pong", rttMs: now - sent, serverTime });
    this.emitLink();
  }

  /** The server announced a close; final reasons stop reconnecting. */
  private serverClosed(reason: string): void {
    if (FINAL_REASONS.has(reason)) this.finalReason = reason;
  }

  /** The socket closed: settle commands, then reconnect unless the close was final. */
  private dropped(socket: WebSocketLike): void {
    if (socket !== this.socket) return;
    this.stopPing();
    this.resetPacing();
    this.pending.failAll();
    this.link.noteSocket(false, Date.now());
    this.emitLink();
    if (this.finalReason) {
      this.finish(this.finalReason);
      return;
    }
    this.lostSince ??= Date.now();
    if (Date.now() - this.lostSince >= GIVE_UP_MS) {
      this.finish("unreachable");
      return;
    }
    const delay = this.timing.backoffMs[Math.min(this.attempt, this.timing.backoffMs.length - 1)] ?? 1_000;
    this.attempt += 1;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connect();
    }, delay);
  }

  /** Tears everything down once and reports why. */
  private finish(reason: string): void {
    if (this.finished) return;
    this.finished = true;
    this.finalReason ??= reason;
    this.stopPing();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const socket = this.socket;
    this.socket = null;
    this.welcomed = false;
    this.resetPacing();
    this.pending.failAll();
    if (socket) {
      socket.onclose = null;
      socket.close();
    }
    this.emit({ kind: "closed", reason: this.finalReason });
    this.listeners.clear();
  }

  /** Queues one client frame for the open socket, paced under the server's flood limit. */
  private write(message: ClientMsg): void {
    if (this.socket?.readyState === SOCKET_OPEN) this.pacer.push(JSON.stringify(message));
  }

  /** Puts one paced frame on the socket if it is still open; a command's ack timeout starts here. */
  private sendFrame(frame: string): void {
    if (this.socket?.readyState !== SOCKET_OPEN) return;
    this.socket.send(frame);
    const id = this.queuedIds.get(frame);
    if (id !== undefined) {
      this.queuedIds.delete(frame);
      this.pending.sent(id);
    }
  }

  /** Drops every queued frame and command (the socket closed or reopened). */
  private resetPacing(): void {
    this.commandPacer.reset();
    this.pacer.reset();
    this.queuedIds.clear();
  }

  /** Stops the heartbeat. */
  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  /** Publishes the current link state. */
  private emitLink(): void {
    this.emit({ kind: "link", health: this.link.read(Date.now()) });
  }

  /** Calls every listener. */
  private emit(event: SocketEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }
}

/** Parses JSON text, or undefined when it is not JSON. */
function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
