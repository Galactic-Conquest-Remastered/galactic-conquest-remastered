// Starred campaigns: what the store keeps, and that a saved seat stays with the host that gave it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Result } from "true-myth";
import { CampaignTransport } from "../net/CampaignTransport.js";
import { JoinFlow } from "./JoinFlow.js";
import { SessionCatalog } from "./SessionCatalog.js";
import { StarredCampaigns, type StarredCampaign } from "./StarredCampaigns.js";

const PIN = "ab".repeat(32);
const OTHER_PIN = "cd".repeat(32);

/** An EOS join code for campaign `match-1` on host `host` with certificate `pin`. */
function code(host: string, pin = PIN): string {
  return `eos:${host.repeat(32)}/match-1#${pin}`;
}

const STAR: StarredCampaign = { matchID: "match-1", fingerprint: PIN, name: "Friday", play: "pvp", factionA: "Rebels", factionB: "Empire" };

/** A Map-backed localStorage, as this test environment has none. */
function memoryStorage(): Storage {
  const items = new Map<string, string>();
  return {
    get length() {
      return items.size;
    },
    clear: () => items.clear(),
    getItem: (key) => items.get(key) ?? null,
    key: (index) => [...items.keys()][index] ?? null,
    removeItem: (key) => void items.delete(key),
    setItem: (key, value) => void items.set(key, String(value)),
  };
}

beforeEach(() => vi.stubGlobal("localStorage", memoryStorage()));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  SessionCatalog.instance.remove("match-1");
});

describe("starred campaigns", () => {
  it("keeps one star per campaign id", () => {
    const store = StarredCampaigns.instance;
    store.add(STAR);
    store.add({ ...STAR, name: "Renamed" });
    expect(store.list().map((star) => star.name)).toEqual(["Renamed"]);
    expect(store.find("match-1")?.name).toBe("Renamed");

    store.remove("match-1");
    expect(store.list()).toEqual([]);
  });

  it("drops stored values that are not stars", () => {
    localStorage.setItem("battlefront.conquest.starred", JSON.stringify([{ matchID: 4 }, null, STAR]));
    expect(StarredCampaigns.instance.list()).toEqual([STAR]);
    localStorage.setItem("battlefront.conquest.starred", "not json");
    expect(StarredCampaigns.instance.list()).toEqual([]);
  });
});

describe("saved seat", () => {
  it("is not sent to a host with another certificate that reuses the campaign id", async () => {
    await SessionCatalog.instance.recordConnected({
      persist: { serverOrigin: "http://127.0.0.1:1", matchID: "match-1", playerID: "3", credentials: "secret", displayName: "D", savedAt: 1, joinCode: code("1") },
      role: "joiner",
      info: { name: "Friday", players: 2, max: 8, phase: "planning" } as never,
    });
    vi.spyOn(CampaignTransport.prototype, "resolve").mockResolvedValue(
      Result.ok({ origin: "http://127.0.0.1:9000", matchID: "match-1", fingerprint: OTHER_PIN, legacyUnpinned: false }),
    );
    const urls: string[] = [];
    vi.stubGlobal("fetch", (input: RequestInfo | URL) => {
      urls.push(String(input));
      const health = String(input).endsWith("/v1/health");
      return Promise.resolve(new Response(health ? JSON.stringify({ ok: true, builtAt: null }) : "{}", { status: health ? 200 : 404 }));
    });
    await JoinFlow.instance.connect({ joinCode: code("9", OTHER_PIN), displayName: "D" });
    // It asks for a new seat instead of presenting the saved one.
    expect(urls.some((url) => url.includes("/v1/campaigns/match-1/join"))).toBe(true);
  });
});
