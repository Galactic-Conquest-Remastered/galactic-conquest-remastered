// Swappable WebSocket construction so the socket client can run against fakes in tests.
import { versionQuery } from "./version.js";

/** The slice of the standard WebSocket the campaign socket uses. */
export type WebSocketLike = {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: unknown) => void) | null;
  onerror: ((event: unknown) => void) | null;
};

/** `WebSocket.OPEN`. */
export const SOCKET_OPEN = 1;

/** Opens WebSockets; production uses the browser's, tests a fake. */
export abstract class WebSocketPort {
  /** Starts connecting to `url`. */
  abstract open(url: string): WebSocketLike;
}

/** Uses the environment's global WebSocket. */
export class BrowserWebSocket extends WebSocketPort {
  private static _instance: BrowserWebSocket | undefined;

  private constructor() {
    super();
  }

  /** Shared browser socket factory. */
  static get instance(): BrowserWebSocket {
    BrowserWebSocket._instance ??= new BrowserWebSocket();
    return BrowserWebSocket._instance;
  }

  /** Opens a socket with `globalThis.WebSocket`. */
  open(url: string): WebSocketLike {
    return new globalThis.WebSocket(url) as unknown as WebSocketLike;
  }
}

/** The `ws://` or `wss://` URL of a campaign socket on an `http(s)://` origin. */
export function campaignSocketUrl(origin: string, matchID: string): string {
  const base = origin.replace(/\/+$/, "").replace(/^http/, "ws");
  return `${base}/v1/campaigns/${encodeURIComponent(matchID)}/ws?${versionQuery()}`;
}
