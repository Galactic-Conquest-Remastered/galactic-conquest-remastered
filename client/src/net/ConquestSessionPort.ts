// Abstract port for the live and the mock campaign session.
import type { Result } from "true-myth/result";
import type { CampaignCommands } from "./CampaignCommands.js";
import type { ChatChannel } from "./wire/chat.js";
import type { ConquestConnectionStatus, ConquestSnapshot } from "./ConquestSessionStore.js";
import type { SaveAction, SaveList } from "./wire/http.js";

/** A seat's proof for the HTTP seat routes (`battle/ticket`, `host/leave`). */
export type SeatAuth = {
  origin: string;
  matchID: string;
  playerID: string;
  credentials: string;
};

/** Session contract consumed by UI screens, hooks, and tests. */
export abstract class ConquestSessionPort {
  /** Typed command senders for this seat. */
  abstract get commands(): CampaignCommands;

  /** Sends a chat line; false when it could not be sent (offline). */
  abstract say(channel: ChatChannel, text: string): boolean;

  /** Latest snapshot for hooks. */
  abstract getSnapshot(): ConquestSnapshot;

  /** Registers a React external-store listener. */
  abstract subscribe(listener: () => void): () => void;

  /** This seat's in-memory credentials, or null when there is no real server (mock). */
  abstract seat(): SeatAuth | null;

  /** Lists or changes the campaign's saves, answering with the list afterwards; only the host may. */
  abstract saves(action: SaveAction): Promise<Result<SaveList, string>>;

  /** Stops the session and clears subscriptions. */
  abstract dispose(): void;

  /** Socket connection status. */
  get connectionStatus(): ConquestConnectionStatus {
    return this.getSnapshot().status;
  }
}
