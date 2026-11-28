// Node e2e helper: real WebSockets that also keep every raw server frame for contract checks.
import { WebSocketPort, type WebSocketLike } from "../WebSocketPort.js";

/** Opens global WebSockets and records the text of every frame they receive. */
export class RecordingWebSocketPort extends WebSocketPort {
  readonly frames: string[] = [];

  /** Opens a socket and records its incoming frames alongside the session's own handler. */
  open(url: string): WebSocketLike {
    const socket = new globalThis.WebSocket(url);
    socket.addEventListener("message", (event) => {
      if (typeof event.data === "string") this.frames.push(event.data);
    });
    return socket as unknown as WebSocketLike;
  }
}
