// Session over a fake socket: auth, first view, unauthorized without waiting, command ack/reject, ping, events, reconnect.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fixtureView } from "../galaxy/model/testing/fixtureViews.js";
import { ConquestSession } from "./ConquestSession.js";
import { SessionStore } from "./SessionStore.js";
import { FakeWebSocketPort } from "./testing/FakeWebSocket.js";
import type { ChatLine } from "./wire/chat.js";
import type { CampaignView } from "./wire/view.js";
import { versionQuery } from "./version.js";

const SEAT = { serverUrl: "http://127.0.0.1:9000/", matchID: "camp1", playerID: "0", credentials: "secret", displayName: "Dev" };

/** Opens a session and lets the fake server accept it with `view`. */
async function opened(port: FakeWebSocketPort, view: CampaignView) {
  const pending = ConquestSession.open({ ...SEAT, sockets: port });
  const socket = port.last;
  socket.open();
  socket.push({ type: "welcome", playerId: "0" });
  socket.push({ type: "snapshot", version: 3, view });
  const session = (await pending).unwrapOrElse((error) => {
    throw new Error(error);
  });
  return { session, socket };
}

describe("ConquestSession", () => {
  let view: CampaignView;
  beforeEach(async () => {
    view = await fixtureView();
    SessionStore.instance.clear();
  });
  afterEach(() => vi.useRealTimers());

  it("authenticates on the campaign socket and publishes the first view", async () => {
    const port = new FakeWebSocketPort();
    const { session, socket } = await opened(port, view);
    expect(socket.url).toBe(`ws://127.0.0.1:9000/v1/campaigns/camp1/ws?${versionQuery()}`);
    expect(socket.sent[0]).toEqual({ type: "auth", playerId: "0", credentials: "secret" });
    expect(session.getSnapshot()).toMatchObject({ status: "connected", version: 3 });
    expect(session.getSnapshot().localPlayer).toMatchObject({ playerID: "0", isHost: true, isCommander: true });
    expect(SessionStore.instance.load()).toMatchObject({ serverOrigin: "http://127.0.0.1:9000", matchID: "camp1", playerID: "0" });
    expect(session.seat()).toEqual({ origin: "http://127.0.0.1:9000", matchID: "camp1", playerID: "0", credentials: "secret" });
    session.dispose();
  });

  it("sends chat, keeps lines, and lets a new socket's history replace them", async () => {
    const { session, socket } = await opened(new FakeWebSocketPort(), view);
    const line = (seq: number, text: string): ChatLine => ({ seq, at: 0, channel: "all", side: "a", player: "0", name: "Dev", text });
    expect(session.say("team", "flank")).toBe(true);
    expect(socket.sentOf("chat")).toEqual([{ type: "chat", channel: "team", text: "flank" }]);
    socket.push({ type: "chat", lines: [line(1, "one"), line(2, "two")] });
    socket.push({ type: "chatRefused", reason: "rate-limited" });
    expect(session.getSnapshot().chat.lines.map((held) => held.text)).toEqual(["one", "two"]);
    expect(session.getSnapshot().chat.notice?.reason).toBe("rate-limited");
    socket.push({ type: "welcome", playerId: "0" });
    socket.push({ type: "chat", lines: [line(1, "one"), line(2, "after a restart")] });
    expect(session.getSnapshot().chat.lines.map((held) => held.text)).toEqual(["one", "after a restart"]);
    session.dispose();
  });

  it("fails at once when the server refuses the credentials", async () => {
    const port = new FakeWebSocketPort();
    const pending = ConquestSession.open({ ...SEAT, sockets: port });
    port.last.open();
    port.last.push({ type: "closed", reason: "unauthorized" });
    port.last.drop();
    const result = await pending;
    expect(result.isErr && result.error).toContain("refused this seat");
    expect(port.sockets).toHaveLength(1);
  });

  it("settles a command by its ack and a refused one with the server's reason", async () => {
    const { session, socket } = await opened(new FakeWebSocketPort(), view);
    const ok = session.commands.confirmTurn();
    const refused = session.commands.buyItem("trooper");
    const [first, second] = socket.sentOf("command");
    expect(first?.command).toEqual({ type: "confirmTurn" });
    expect(second?.command).toEqual({ type: "buyItem", item: "trooper" });
    socket.push({ type: "ack", id: first!.id });
    socket.push({ type: "rejected", id: second!.id, reason: { code: "not-enough-credits" } });
    expect((await ok).isOk).toBe(true);
    const failed = await refused;
    expect(failed.isErr && failed.error).toEqual({ kind: "rejected", reason: { code: "not-enough-credits" } });
    session.dispose();
  });

  it("fails commands still waiting when the socket drops", async () => {
    vi.useFakeTimers();
    const { session, socket } = await opened(new FakeWebSocketPort(), view);
    const waiting = session.commands.stand();
    socket.drop();
    const result = await waiting;
    expect(result.isErr && result.error).toEqual({ kind: "offline" });
    expect((await session.commands.stand()).isErr).toBe(true);
    session.dispose();
  });

  it("pings every two seconds with the last round trip", async () => {
    vi.useFakeTimers();
    const { session, socket } = await opened(new FakeWebSocketPort(), view);
    const [firstPing] = socket.sentOf("ping");
    vi.advanceTimersByTime(40);
    socket.push({ type: "pong", sent: firstPing!.sent, serverTime: view.serverTime });
    vi.advanceTimersByTime(2000);
    const pings = socket.sentOf("ping");
    expect(pings).toHaveLength(2);
    expect(pings[1]?.rttMs).toBe(40);
    expect(session.getSnapshot().localConnection).toMatchObject({ status: "good", rttMs: 40 });
    session.dispose();
  });

  it("logs events frames with arrival numbers and the playback window", async () => {
    const { session, socket } = await opened(new FakeWebSocketPort(), view);
    socket.push({ type: "events", version: 4, events: [{ type: "turnStarted", turn: 3 }, { type: "campaignStarted" }], playbackMs: 0 });
    socket.push({ type: "snapshot", version: 4, view });
    const log = session.getSnapshot().events;
    expect(log.entries.map((entry) => [entry.seq, entry.version, entry.event.type])).toEqual([
      [1, 4, "turnStarted"],
      [2, 4, "campaignStarted"],
    ]);
    session.dispose();
  });

  it("holds an events frame until its snapshot, then publishes both in one update", async () => {
    const { session, socket } = await opened(new FakeWebSocketPort(), view);
    const seen: Array<[number, number]> = [];
    session.subscribe(() => {
      const snap = session.getSnapshot();
      seen.push([snap.version, snap.events.entries.length]);
    });
    socket.push({
      type: "events",
      version: 4,
      events: [
        { type: "shipDestroyed", side: "b", ship: "1", planet: "naboo" },
        { type: "planetCaptured", planet: "naboo", from: "b", to: "a" },
      ],
      playbackMs: 3000,
    });
    expect(seen).toEqual([]);
    expect(session.getSnapshot().events.entries).toEqual([]);
    socket.push({ type: "snapshot", version: 4, view: { ...view, turn: view.turn + 1 } });
    expect(seen).toEqual([[4, 2]]);
    expect(session.getSnapshot().view?.turn).toBe(view.turn + 1);
    session.dispose();
  });

  it("drops snapshot and events frames older than the newest one applied", async () => {
    const { session, socket } = await opened(new FakeWebSocketPort(), view);
    const stale = { ...view, turn: view.turn + 7 };
    socket.push({ type: "snapshot", version: 2, view: stale });
    socket.push({ type: "events", version: 1, events: [{ type: "campaignStarted" }], playbackMs: 0 });
    expect(session.getSnapshot().view?.turn).toBe(view.turn);
    expect(session.getSnapshot().version).toBe(3);
    expect(session.getSnapshot().events.entries).toEqual([]);
    session.dispose();
  });

  it("takes any version again after a new socket's welcome", async () => {
    const { session, socket } = await opened(new FakeWebSocketPort(), view);
    socket.push({ type: "welcome", playerId: "0" });
    socket.push({ type: "snapshot", version: 1, view: { ...view, turn: view.turn + 1 } });
    expect(session.getSnapshot().version).toBe(1);
    session.dispose();
  });

  it("reconnects with backoff after a drop and re-authenticates", async () => {
    vi.useFakeTimers();
    const port = new FakeWebSocketPort();
    const { session } = await opened(port, view);
    port.last.drop();
    expect(session.getSnapshot().status).toBe("connecting");
    vi.advanceTimersByTime(500);
    expect(port.sockets).toHaveLength(2);
    port.last.open();
    expect(port.last.sent[0]?.type).toBe("auth");
    session.dispose();
  });

  it("stops for good when the server removes the seat", async () => {
    vi.useFakeTimers();
    const port = new FakeWebSocketPort();
    const { session } = await opened(port, view);
    port.last.push({ type: "closed", reason: "removed" });
    port.last.drop();
    vi.advanceTimersByTime(10_000);
    expect(port.sockets).toHaveLength(1);
    expect(session.getSnapshot()).toMatchObject({ status: "disconnected", closedReason: "removed" });
  });
});
