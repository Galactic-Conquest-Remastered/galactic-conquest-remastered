// Fetches the Kyber server id and password for this seat's battle. The password is not stored.
import { Result } from "true-myth";
import { ConquestApi } from "./ConquestApi.js";
import type { SeatAuth } from "./ConquestSessionPort.js";
import { BrowserHttpFetch, type HttpFetchPort } from "./HttpFetchPort.js";

/** Readable text for the ticket route's refusals. */
const REFUSALS: Record<string, string> = {
  no_battle: "No battle is running.",
  not_participant: "Your side is not fighting this battle.",
  unauthorized: "The campaign server refused this seat.",
};

/** Asks the server for this seat's Kyber server id and join password. */
export class BattleJoinTicket {
  private constructor() {}

  /** Calls `POST /v1/campaigns/:id/battle/ticket`; the nonce stays on the server's ticket. */
  static async fetch(
    seat: SeatAuth,
    http: HttpFetchPort = BrowserHttpFetch.instance,
  ): Promise<Result<{ serverId: string; password: string }, Error>> {
    const api = ConquestApi.forOrigin(seat.origin, http);
    const response = await api.battleTicket(seat.matchID, { playerID: seat.playerID, credentials: seat.credentials });
    if (response.isErr) {
      const { status, error } = response.error;
      const known = REFUSALS[error.code];
      return Result.err(new Error(known ?? `Battle join failed (${status} ${error.code}): ${error.message}`));
    }
    return Result.ok({ serverId: response.value.serverId, password: response.value.password });
  }
}
