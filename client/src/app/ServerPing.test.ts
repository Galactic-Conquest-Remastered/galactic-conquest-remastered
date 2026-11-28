// Tests for the resume-list server ping: online, offline, bad body, and remote-origin checks.
import { describe, expect, it } from "vitest";
import { isRemoteOrigin, pingServer } from "./ServerPing.js";

const INFO = {
  name: "Test campaign",
  factions: { a: { id: "rebels", name: "Rebel Alliance" }, b: { id: "empire", name: "Galactic Empire" } },
  matchID: "m1",
  players: 2,
  max: 4,
  phase: "lobby",
  joinPasswordRequired: false,
  hostingMode: "dedicated",
  singleplayer: false,
  modsEditable: false,
  galaxy: { name: "Classic", planetCount: 20 },
};

function fetchReturning(body: unknown, status = 200): typeof fetch {
  return (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
}

describe("pingServer", () => {
  it("reports online with the parsed info", async () => {
    const result = await pingServer("https://example.test/", "m1", 1000, fetchReturning(INFO));
    expect(result.online).toBe(true);
    if (result.online) expect(result.info.players).toBe(2);
  });

  it("reports offline when the request fails", async () => {
    const failing = (async () => {
      throw new TypeError("network down");
    }) as typeof fetch;
    expect(await pingServer("https://example.test", "m1", 1000, failing)).toEqual({ online: false });
  });

  it("reports offline for a non-OK status or a body that is not /gc/info", async () => {
    expect(await pingServer("https://example.test", "m1", 1000, fetchReturning(INFO, 503))).toEqual({ online: false });
    expect(await pingServer("https://example.test", "m1", 1000, fetchReturning({ nope: true }))).toEqual({ online: false });
  });
});

describe("isRemoteOrigin", () => {
  it("treats this PC as local and other hosts as remote", () => {
    expect(isRemoteOrigin("http://127.0.0.1:8000")).toBe(false);
    expect(isRemoteOrigin("http://localhost:8000")).toBe(false);
    expect(isRemoteOrigin("https://games.example.test")).toBe(true);
  });
});
