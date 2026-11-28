// Battle ticket fetch on the new route; the password stays in memory and refusals read clearly.
import { describe, expect, it } from "vitest";
import { BattleJoinTicket } from "./BattleJoinTicket.js";
import { FakeHttpFetch } from "./testing/FakeHttpFetch.js";

const SEAT = { origin: "http://127.0.0.1:7000", matchID: "m1", playerID: "2", credentials: "cred" };

describe("BattleJoinTicket.fetch", () => {
  it("posts the seat proof and returns the server id and password", async () => {
    const http = new FakeHttpFetch(() => FakeHttpFetch.json({ serverId: "kyber-1", password: "pw", nonce: "n" }));
    const ticket = await BattleJoinTicket.fetch(SEAT, http);
    expect(http.calls[0]?.url).toBe("http://127.0.0.1:7000/v1/campaigns/m1/battle/ticket");
    expect(JSON.parse(String(http.calls[0]?.init?.body))).toEqual({ playerID: "2", credentials: "cred" });
    expect(ticket.isOk && ticket.value).toEqual({ serverId: "kyber-1", password: "pw" });
  });

  it("explains a refusal", async () => {
    const http = new FakeHttpFetch(() =>
      FakeHttpFetch.json({ error: { code: "not_participant", message: "not in this battle" } }, 403),
    );
    const ticket = await BattleJoinTicket.fetch(SEAT, http);
    expect(ticket.isErr && ticket.error.message).toBe("Your side is not fighting this battle.");
  });

  it("returns an error when the server cannot be reached", async () => {
    const http = new FakeHttpFetch(() => {
      throw new TypeError("Failed to fetch");
    });
    const ticket = await BattleJoinTicket.fetch(SEAT, http);
    expect(ticket.isErr).toBe(true);
  });
});
