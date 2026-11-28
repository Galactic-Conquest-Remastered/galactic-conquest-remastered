// JoinFlow: invalid codes, unpinned codes to another machine, and the join password probe against the `/v1` info route.
import { afterEach, describe, expect, it, vi } from "vitest";
import { UNPINNED_REMOTE_ERROR } from "../net/CampaignTransport.js";
import { JoinFlow } from "./JoinFlow.js";

/** Stubs global fetch with a server whose campaign `match-1` does or does not need a join password. */
function serveInfo(joinPasswordRequired: boolean): string[] {
  const urls: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    if (!url.endsWith("/v1/campaigns/match-1/info")) return new Response("{}", { status: 404 });
    return new Response(
      JSON.stringify({
        name: "Remote",
        factions: { a: { id: "rebel-alliance", name: "Rebel Alliance" }, b: { id: "galactic-empire", name: "Galactic Empire" } },
        matchID: "match-1",
        players: 1,
        max: 6,
        phase: "lobby",
        joinPasswordRequired,
        hostingMode: "local",
        singleplayer: false,
        modsEditable: true,
        galaxy: { name: "Classic", planetCount: 20 },
      }),
      { status: 200 },
    );
  });
  return urls;
}

describe("JoinFlow", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("rejects invalid join codes", async () => {
    const result = await JoinFlow.instance.connect({ joinCode: "not-a-code", displayName: "Tester" });

    expect(result.isErr).toBe(true);
  });

  it("refuses an unpinned code to another machine before sending the password", async () => {
    const urls = serveInfo(true);

    const result = await JoinFlow.instance.connect({ joinCode: "192.168.1.20:8000/match-1", displayName: "Tester", password: "hunter2" });

    expect(result.isErr && result.error).toBe(UNPINNED_REMOTE_ERROR);
    expect(urls).toEqual([]);
  });
});
