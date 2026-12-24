// Net-layer checks from the 2026-11-25 review: the decided behavior, so they fail until the fixes land.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureView } from "../galaxy/model/testing/fixtureViews.js";
import { CampaignCommands } from "./CampaignCommands.js";
import { CampaignSocket, type SocketEvent } from "./CampaignSocket.js";
import { ConquestApi } from "./ConquestApi.js";
import { ConquestSession } from "./ConquestSession.js";
import { SessionStore } from "./SessionStore.js";
import { FakeHttpFetch } from "./testing/FakeHttpFetch.js";
import { FakeWebSocketPort, type FakeSocket } from "./testing/FakeWebSocket.js";

/** A socket that is open and welcomed by the fake server. */
function welcomedSocket(): { socket: CampaignSocket; port: FakeWebSocketPort; wire: FakeSocket; events: SocketEvent[] } {
  const port = new FakeWebSocketPort();
  const socket = new CampaignSocket({ url: "ws://x/v1/campaigns/c/ws", playerId: "0", credentials: "secret" }, port);
  const events: SocketEvent[] = [];
  socket.subscribe((event) => events.push(event));
  socket.start();
  const wire = port.last;
  wire.open();
  wire.push({ type: "welcome", playerId: "0" });
  return { socket, port, wire, events };
}

/** Close reasons the socket reported. */
function closes(events: SocketEvent[]): string[] {
  return events.flatMap((event) => (event.kind === "closed" ? [event.reason] : []));
}

describe("review: campaign socket closes", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("treats a deliberate server shutdown as final: no reconnect, and the reason is reported", () => {
    const { port, wire, events } = welcomedSocket();
    wire.push({ type: "closed", reason: "shutdown" });
    wire.drop();
    vi.advanceTimersByTime(30_000);
    expect(port.sockets, "reconnected after a deliberate shutdown").toHaveLength(1);
    expect(closes(events)).toEqual(["shutdown"]);
  });

  it("gives up after 2 minutes of failed reconnects when the host vanished without a word", () => {
    const { port, wire, events } = welcomedSocket();
    wire.drop();
    for (let elapsed = 0; elapsed < 135_000; elapsed += 500) {
      vi.advanceTimersByTime(500);
      const latest = port.last;
      if (latest !== wire && latest.readyState !== 3) latest.drop();
    }
    expect(closes(events).length, "kept reconnecting forever").toBe(1);
    const count = port.sockets.length;
    vi.advanceTimersByTime(60_000);
    expect(port.sockets.length, "dialled again after giving up").toBe(count);
  });

  it("starts a command's ack timeout when its frame is sent, not when it is queued", async () => {
    const { socket, wire } = welcomedSocket();
    const settled: number[] = [];
    for (let i = 0; i < 150; i += 1) {
      void socket.send({ type: "editSettings", patch: { name: `N${i}` } }).then(() => settled.push(i));
    }
    await vi.advanceTimersByTimeAsync(10_500);
    const sentNames = new Set(wire.sentOf("command").map((frame) => (frame.command.type === "editSettings" ? frame.command.patch.name : "")));
    expect(sentNames.has("N149"), "test setup: the last command should still be queued").toBe(false);
    expect(settled.includes(149), "a queued command timed out before it was ever sent").toBe(false);
    socket.stop();
  });

  it("stops with an outdated reason when the server speaks another protocol version", () => {
    const port = new FakeWebSocketPort();
    const socket = new CampaignSocket({ url: "ws://x/v1/campaigns/c/ws", playerId: "0", credentials: "secret" }, port);
    const events: SocketEvent[] = [];
    socket.subscribe((event) => events.push(event));
    socket.start();
    port.last.open();
    port.last.push({ type: "welcome", playerId: "0", protocolVersion: 999_999 });
    expect(closes(events), "a mismatched protocol version was accepted silently").toEqual(["client-outdated"]);
  });
});

describe("review: session events across a new socket", () => {
  beforeEach(() => SessionStore.instance.clear());

  it("drops events held from the old socket when a new socket's welcome arrives", async () => {
    const view = await fixtureView();
    const port = new FakeWebSocketPort();
    const pending = ConquestSession.open({ serverUrl: "http://127.0.0.1:9000/", matchID: "c", playerID: "0", credentials: "s", displayName: "D", sockets: port });
    port.last.open();
    port.last.push({ type: "welcome", playerId: "0" });
    port.last.push({ type: "snapshot", version: 3, view });
    const session = (await pending).unwrapOrElse((error) => {
      throw new Error(error);
    });
    port.last.push({ type: "events", version: 5, events: [{ type: "campaignStarted" }], playbackMs: 0 });
    port.last.push({ type: "welcome", playerId: "0" });
    port.last.push({ type: "snapshot", version: 4, view });
    expect(session.getSnapshot().events.entries, "old-socket events were published on a new socket's snapshot").toEqual([]);
    session.dispose();
  });
});

/** A Map-backed localStorage, installed when the test environment has none. */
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

describe("review: commands and storage", () => {
  beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));
  afterEach(() => vi.unstubAllGlobals());

  it("has no withdraw-candidacy command", () => {
    expect("withdraw" in CampaignCommands.prototype, "withdraw is still on the client").toBe(false);
  });

  it("never keeps seat credentials in localStorage", () => {
    SessionStore.instance.save({ serverOrigin: "http://h", matchID: "m", playerID: "0", credentials: "TOP-SECRET", displayName: "D", savedAt: 1 });
    const stored = Array.from({ length: localStorage.length }, (_, index) => localStorage.getItem(localStorage.key(index) ?? "") ?? "").join("\n");
    SessionStore.instance.clear();
    expect(stored.includes("TOP-SECRET"), "seat credentials were written to localStorage").toBe(false);
  });

  it("returns nothing instead of a broken record when the stored session is from an old schema", () => {
    localStorage.setItem("battlefront.conquest.session", JSON.stringify({ matchID: "m" }));
    const loaded = SessionStore.instance.load();
    localStorage.removeItem("battlefront.conquest.session");
    expect(loaded, "an old-schema record without serverOrigin was returned").toBeUndefined();
  });
});

describe("review: http timeouts", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("gives up on a request the server never answers", async () => {
    const hanging = new FakeHttpFetch(() => FakeHttpFetch.json({}));
    hanging.fetch = (_input, init) =>
      new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
    const api = ConquestApi.forOrigin("http://127.0.0.1:9", hanging);
    let done = false;
    void api.info("m").then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(done, "a request with no answer waited forever").toBe(true);
  });
});
