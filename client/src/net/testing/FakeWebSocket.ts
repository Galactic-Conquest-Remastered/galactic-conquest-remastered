// In-memory WebSocket and factory for socket client tests: records frames and lets tests push server frames.
import { SOCKET_OPEN, WebSocketPort, type WebSocketLike } from "../WebSocketPort.js";
import type { ClientMsg, ServerMsg } from "../wire/messages.js";

/** One fake socket the test drives from the server side. */
export class FakeSocket implements WebSocketLike {
  readyState = 0;
  readonly sent: ClientMsg[] = [];
  onopen: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  constructor(readonly url: string) {}

  /** Records a client frame. */
  send(data: string): void {
    this.sent.push(JSON.parse(data) as ClientMsg);
  }

  /** Closes from the client side. */
  close(): void {
    this.drop();
  }

  /** The server accepted the connection. */
  open(): void {
    this.readyState = SOCKET_OPEN;
    this.onopen?.({});
  }

  /** The server sends one frame. */
  push(message: ServerMsg): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }

  /** The connection dropped. */
  drop(): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({});
  }

  /** Frames of one type the client sent. */
  sentOf<T extends ClientMsg["type"]>(type: T): Extract<ClientMsg, { type: T }>[] {
    return this.sent.filter((message): message is Extract<ClientMsg, { type: T }> => message.type === type);
  }
}

/** Factory handing out FakeSockets in order. */
export class FakeWebSocketPort extends WebSocketPort {
  readonly sockets: FakeSocket[] = [];

  /** Opens a new fake socket. */
  open(url: string): FakeSocket {
    const socket = new FakeSocket(url);
    this.sockets.push(socket);
    return socket;
  }

  /** The newest socket. */
  get last(): FakeSocket {
    const socket = this.sockets.at(-1);
    if (!socket) throw new Error("no socket opened");
    return socket;
  }
}
