// App-layer checks from the 2026-11-25 review: the decided behavior, so they fail until the fixes land.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Result } from "true-myth";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listRunningMatches } from "../campaigns.js";
import { fixtureView } from "../galaxy/model/testing/fixtureViews.js";
import { ConquestSession } from "../net/ConquestSession.js";
import { ConquestProvider } from "../net/hooks/ConquestProvider.js";
import { SessionStore } from "../net/SessionStore.js";
import { FakeWebSocketPort } from "../net/testing/FakeWebSocket.js";
import { CampaignListing, MockListingPort, type ListedCampaign } from "./CampaignListing.js";
import { SessionDisconnectMonitor } from "./ConquestAppBridge.js";
import { SessionCatalog } from "./SessionCatalog.js";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A session over a fake socket, accepted with the fixture view. */
async function openSession(port: FakeWebSocketPort) {
  const view = await fixtureView();
  const pending = ConquestSession.open({ serverUrl: "http://127.0.0.1:9000/", matchID: "c", playerID: "0", credentials: "s", displayName: "D", sockets: port });
  port.last.open();
  port.last.push({ type: "welcome", playerId: "0" });
  port.last.push({ type: "snapshot", version: 3, view });
  const session = (await pending).unwrapOrElse((error) => {
    throw new Error(error);
  });
  return { session, view };
}

describe("review: disconnect monitor", () => {
  let root: Root;
  beforeEach(() => {
    SessionStore.instance.clear();
    root = createRoot(document.createElement("div"));
  });
  afterEach(() => act(() => root.unmount()));

  it("still reports a kick in a later campaign after an earlier campaign's host ended it", async () => {
    const hostEnded = vi.fn();
    const disconnected = vi.fn();
    const first = new FakeWebSocketPort();
    const a = await openSession(first);
    const tree = (session: ConquestSession) =>
      createElement(ConquestProvider, { session, children: createElement(SessionDisconnectMonitor, { onDisconnected: disconnected, onHostEnded: hostEnded }) });
    await act(async () => root.render(tree(a.session)));
    await act(async () => first.last.push({ type: "snapshot", version: 4, view: { ...a.view, ended: { by: "Host" } } }));
    expect(hostEnded).toHaveBeenCalledTimes(1);

    const second = new FakeWebSocketPort();
    const b = await openSession(second);
    await act(async () => root.render(tree(b.session)));
    await act(async () => {
      second.last.push({ type: "closed", reason: "removed" });
      second.last.drop();
    });
    expect(disconnected.mock.calls.length + hostEnded.mock.calls.length, "a kick after an earlier host-ended campaign was ignored").toBe(2);
    a.session.dispose();
    b.session.dispose();
  });
});

describe("review: resume list", () => {
  it("lists a joined campaign reached through the loopback join proxy", async () => {
    const peer = "a".repeat(32);
    await SessionCatalog.instance.recordConnected({
      persist: { serverOrigin: "http://127.0.0.1:51234", matchID: "proxied", playerID: "3", credentials: "c", displayName: "D", savedAt: 1, joinCode: `eos:${peer}/proxied#${"ab".repeat(32)}` },
      role: "joiner",
      info: { name: "Proxied", players: 2, max: 8, phase: "planning" } as never,
    });
    const listed = listRunningMatches().map((match) => match.id);
    SessionCatalog.instance.remove("proxied");
    expect(listed, "a campaign joined through the pinned proxy never shows on Resume").toContain("proxied");
  });
});

describe("review: session catalog", () => {
  it("keeps a hosted campaign's saved settings when the seat is resumed", async () => {
    const persist = { serverOrigin: "http://127.0.0.1:7000", matchID: "kept", playerID: "0", credentials: "c", displayName: "D", savedAt: 1 };
    const settings = { name: "Kept", factions: { a: "rebel-alliance", b: "galactic-empire" }, galaxyId: "full-galaxy-small", maxPlayers: 8 } as never;
    await SessionCatalog.instance.recordConnected({ persist, role: "host", settings, info: { name: "Kept", players: 1, max: 8, phase: "lobby" } as never });
    await SessionCatalog.instance.recordConnected({ persist: { ...persist, savedAt: 2 }, role: "host", info: { name: "Kept", players: 1, max: 8, phase: "planning" } as never });
    const row = SessionCatalog.instance.find("kept");
    SessionCatalog.instance.remove("kept");
    expect(row?.savedSettings, "resuming erased the saved settings").toBeDefined();
    expect(row?.galaxyLabel).toBe("full-galaxy-small");
  });
});

describe("review: campaign listings", () => {
  afterEach(() => CampaignListing.overrideForTests(undefined));

  it("drops a malformed listing from search instead of letting it break the browser", async () => {
    const good: ListedCampaign = {
      name: "Good", factionA: "Rebels", factionB: "Empire", planets: 10, players: 1, maxPlayers: 8, startedAt: 0,
      inProgress: false, password: false, matchID: "good1234", fingerprint: "ab".repeat(32), host: "a".repeat(32), play: "pvp",
    };
    const bad = { ...good, matchID: "bad", host: "not-an-eos-id", fingerprint: "zz" } as ListedCampaign;
    class Port extends MockListingPort {
      override search() {
        return Promise.resolve(Result.ok<ListedCampaign[], string>([good, bad]));
      }
    }
    CampaignListing.overrideForTests(new Port());
    const found = await CampaignListing.instance.search();
    const ids = found.isOk ? found.value.map((row) => row.matchID) : [];
    expect(ids, "a malformed listing reached the browser").toEqual(["good1234"]);
    expect(() => CampaignListing.joinCode(bad), "a malformed listing throws when clicked").not.toThrow();
  });
});
