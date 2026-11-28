// CampaignSocket pacing and closes: a command burst stays under the server's flood and command limits, a reconnect drops the backlog, and `replaced` is final.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CampaignSocket } from "./CampaignSocket.js";
import { COMMANDS_PER_SECOND, FRAMES_PER_SECOND } from "./FramePacer.js";
import { FakeWebSocketPort, type FakeSocket } from "./testing/FakeWebSocket.js";

/** A socket that is open and welcomed by the fake server. */
function welcomedSocket(): { socket: CampaignSocket; port: FakeWebSocketPort; wire: FakeSocket } {
  const port = new FakeWebSocketPort();
  const socket = new CampaignSocket({ url: "ws://x/v1/campaigns/c/ws", playerId: "0", credentials: "secret" }, port);
  socket.start();
  const wire = port.last;
  wire.open();
  wire.push({ type: "welcome", playerId: "0" });
  return { socket, port, wire };
}

describe("CampaignSocket pacing", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("puts at most the frame budget on the wire in the first second of a burst", () => {
    const { socket, wire } = welcomedSocket();
    const before = wire.sent.length;

    for (let i = 0; i < 60; i += 1) void socket.send({ type: "editSettings", patch: { name: `N${i}` } });

    expect(wire.sent.length - before).toBeLessThanOrEqual(FRAMES_PER_SECOND);
    socket.stop();
  });

  it("sends every command of the burst, in order, over the next seconds", () => {
    const { socket, wire } = welcomedSocket();

    for (let i = 0; i < 60; i += 1) void socket.send({ type: "editSettings", patch: { name: `N${i}` } });
    vi.advanceTimersByTime(6_000);

    const names = wire.sentOf("command").map((frame) => (frame.command.type === "editSettings" ? frame.command.patch.name : null));
    expect(names).toEqual(Array.from({ length: 60 }, (_, i) => `N${i}`));
    socket.stop();
  });

  it("sends at most the command budget in each second of a burst", () => {
    const { socket, wire } = welcomedSocket();
    const perSecond: number[] = [];

    for (let i = 0; i < 60; i += 1) void socket.send({ type: "editSettings", patch: { name: `N${i}` } });
    for (let second = 0; second < 7; second += 1) {
      const before = wire.sentOf("command").length;
      vi.advanceTimersByTime(second === 0 ? 0 : 1_000);
      perSecond.push(wire.sentOf("command").length - before);
    }

    expect(Math.max(...perSecond)).toBeLessThanOrEqual(COMMANDS_PER_SECOND);
    expect(wire.sentOf("command")).toHaveLength(60);
    socket.stop();
  });

  it("does not resend a dropped socket's backlog on the new socket", () => {
    const { socket, port, wire } = welcomedSocket();
    for (let i = 0; i < 60; i += 1) void socket.send({ type: "editSettings", patch: { name: `N${i}` } });

    wire.drop();
    vi.advanceTimersByTime(500);
    port.last.open();
    vi.advanceTimersByTime(3_000);

    expect(port.last.sent.map((frame) => frame.type)).toEqual(["auth"]);
    socket.stop();
  });

  it("does not reconnect after the server replaced the socket with a newer one", () => {
    const { socket, port, wire } = welcomedSocket();
    const closes: string[] = [];
    socket.subscribe((event) => event.kind === "closed" && closes.push(event.reason));

    wire.push({ type: "closed", reason: "replaced" });
    wire.drop();
    vi.advanceTimersByTime(10_000);

    expect(port.sockets).toHaveLength(1);
    expect(closes).toEqual(["replaced"]);
  });
});
