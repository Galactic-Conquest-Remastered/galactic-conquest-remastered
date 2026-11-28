// ConquestApi over a fake fetch: `/v1` routes, error bodies, bad bodies, and network failure as results.
import { describe, expect, it } from "vitest";
import fixtures from "./wire/fixtures/http.json";
import { ConquestApi } from "./ConquestApi.js";
import { FakeHttpFetch } from "./testing/FakeHttpFetch.js";

describe("ConquestApi", () => {
  it("reads one campaign's info on its /v1 route", async () => {
    const http = new FakeHttpFetch(() => FakeHttpFetch.json(fixtures.info));
    const info = await ConquestApi.forOrigin("http://h:1/", http).info("mock-campaign");
    expect(http.calls[0]?.url).toBe("http://h:1/v1/campaigns/mock-campaign/info");
    expect(info.isOk && info.value.name).toBe("Dev galaxy");
  });

  it("posts the join body and returns the seat", async () => {
    const http = new FakeHttpFetch(() => FakeHttpFetch.json(fixtures.joinResponse));
    const joined = await ConquestApi.forOrigin("http://h:2", http).join("mock-campaign", { name: "Dev_Rebel" });
    expect(http.calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(http.calls[0]?.init?.body))).toEqual({ name: "Dev_Rebel" });
    expect(joined.isOk && joined.value.playerID).toBe("0");
  });

  it("maps a JSON error body to an http error", async () => {
    const http = new FakeHttpFetch(() => FakeHttpFetch.json(fixtures.error, 403));
    const joined = await ConquestApi.forOrigin("http://h:3", http).join("m", { name: "x" });
    expect(joined.isOk ? null : joined.error).toEqual({
      kind: "http",
      status: 403,
      error: { code: "join_denied", message: "Invalid join password" },
    });
  });

  it("returns a network error instead of throwing when the server is unreachable", async () => {
    const http = new FakeHttpFetch(() => {
      throw new TypeError("Failed to fetch");
    });
    const api = ConquestApi.forOrigin("http://h:4", http);
    const info = await api.info("m");
    expect(info.isOk ? null : info.error.kind).toBe("network");
    expect(await api.health()).toBe(false);
  });

  it("flags a success body that does not match the protocol", async () => {
    const http = new FakeHttpFetch(() => FakeHttpFetch.json({ nope: true }));
    const info = await ConquestApi.forOrigin("http://h:5", http).info("m");
    expect(info.isOk ? null : info.error.error.code).toBe("invalid_response");
  });

  it("accepts the host leave route's empty 204", async () => {
    const http = new FakeHttpFetch(() => new Response(null, { status: 204 }));
    const left = await ConquestApi.forOrigin("http://h:6", http).hostLeave("m", { playerID: "0", credentials: "c" });
    expect(left.isOk).toBe(true);
    expect(http.calls[0]?.url).toBe("http://h:6/v1/campaigns/m/host/leave");
  });
});
