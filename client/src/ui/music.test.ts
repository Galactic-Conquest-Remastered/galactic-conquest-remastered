// Checks that music playback starts across every matchup (ambient and battle) and recovers when tracks fail.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GalaxyHud } from "../galaxy/GalaxyHud";
import { aggregateOf, fixtureView } from "../galaxy/model/testing/fixtureViews.js";
import { ConquestSession } from "../net/ConquestSession.js";
import { ConquestProvider } from "../net/hooks/ConquestProvider.js";
import { SessionStore } from "../net/SessionStore.js";
import { FakeWebSocketPort } from "../net/testing/FakeWebSocket.js";
import type { CampaignView } from "../net/wire/view.js";
import {
  musicDebugState,
  resetMusicForTests,
  selectBedTracks,
  setGalaxyMusicBed,
  setMusicScope,
} from "./music";
import { setMusicTracksForTests, tracksFromPaths, type MusicTrack } from "./musicTracks";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Minimal fake Audio element tracking play/pause, listeners, and URL load errors.
class FakeAudio extends EventTarget {
  src: string;
  preload = "";
  volume = 0;
  paused = true;
  duration = 120;
  currentTime = 0;
  error: MediaError | null = null;
  playCount = 0;

  constructor(src = "") {
    super();
    this.src = src;
  }

  // Starts playback unless marked broken by the test harness.
  play(): Promise<void> {
    this.playCount++;
    if (this.error) return Promise.reject(new DOMException("Failed to load", "NotSupportedError"));
    this.paused = false;
    return Promise.resolve();
  }

  // Pauses playback.
  pause(): void {
    this.paused = true;
  }

  // Releases src when retired or errored.
  removeAttribute(name: string): void {
    if (name === "src") this.src = "";
  }

  // No-op reload after clearing src.
  load(): void {}
}

// Catalog covering menu, ambient, battle, and final-battle pools across factions.
const SAMPLE_CATALOG: MusicTrack[] = tracksFromPaths([
  "music/menu/any/theme.ogg",
  "music/ambient/any/calm.ogg",
  "music/ambient/galactic-empire+first-order/gcw.ogg",
  "music/ambient/galactic-republic+separatist-alliance/cw.ogg",
  "music/battle/rebel-alliance+galactic-empire/imperial.ogg",
  "music/battle/galactic-republic+separatist-alliance/cis.ogg",
  "music/battle/final-battle/finale.ogg",
]);

// All 6 canonical faction ids from content/factions.
function loadShippedFactions(): string[] {
  const dir = resolve(process.cwd(), "../content/factions");
  return readdirSync(dir)
    .filter((name) => name.endsWith(".faction.json"))
    .map((name) => (JSON.parse(readFileSync(join(dir, name), "utf8")) as { id: string }).id)
    .sort();
}

// Real game-assets music catalog when present on disk, or the sample catalog in bare worktrees.
function catalogForEnv(): MusicTrack[] {
  const musicList = resolve(process.cwd(), "game-assets/music.json");
  if (!existsSync(musicList)) return SAMPLE_CATALOG;
  return tracksFromPaths(JSON.parse(readFileSync(musicList, "utf8")) as string[]);
}

describe("music engine matchup playback", () => {
  const created: FakeAudio[] = [];
  let failingUrls = new Set<string>();

  beforeEach(() => {
    vi.useFakeTimers();
    created.length = 0;
    failingUrls = new Set<string>();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    vi.stubGlobal(
      "Audio",
      class extends FakeAudio {
        constructor(url = "") {
          super(url);
          if (failingUrls.has(url)) {
            this.error = { code: 4, message: "NotFound" } as MediaError;
          }
          created.push(this);
        }
      },
    );
    resetMusicForTests();
    setMusicTracksForTests(catalogForEnv());
  });

  afterEach(() => {
    resetMusicForTests();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("plays both ambient and battle music for every matchup pair across all factions", () => {
    const factions = loadShippedFactions();
    setMusicScope("galaxy");

    for (const a of factions) {
      for (const b of factions) {
        if (a === b) continue;
        for (const view of [[a], [b], [a, b]]) {
          setGalaxyMusicBed({ kind: "ambient", factions: view });
          const amb = musicDebugState();
          expect(amb.bed, `${a} vs ${b} (${view.join("+")}) ambient bed`).not.toBeNull();
          expect(amb.bed?.paused, `${a} vs ${b} (${view.join("+")}) ambient paused`).toBe(false);

          setGalaxyMusicBed({ kind: "battle", factions: view, final: false });
          const bat = musicDebugState();
          expect(bat.bed, `${a} vs ${b} (${view.join("+")}) battle bed`).not.toBeNull();
          expect(bat.bed?.paused, `${a} vs ${b} (${view.join("+")}) battle paused`).toBe(false);

          setGalaxyMusicBed({ kind: "battle", factions: view, final: true });
          const fin = musicDebugState();
          expect(fin.bed, `${a} vs ${b} (${view.join("+")}) final battle bed`).not.toBeNull();
          expect(fin.bed?.paused, `${a} vs ${b} (${view.join("+")}) final paused`).toBe(false);
        }
      }
    }
  });

  it("parks ambient on Empire vs CIS battle and resumes the ambient track afterward", () => {
    setMusicScope("galaxy");
    setGalaxyMusicBed({ kind: "ambient", factions: ["galactic-empire"] });
    const firstAmbientSrc = musicDebugState().bed?.src;
    expect(firstAmbientSrc).toBeTruthy();

    setGalaxyMusicBed({ kind: "battle", factions: ["galactic-empire"], final: false });
    const battleState = musicDebugState();
    expect(battleState.bedKey).toBe("battle:galactic-empire");
    expect(battleState.bed?.paused).toBe(false);
    expect(battleState.parked?.src).toBe(firstAmbientSrc);

    setGalaxyMusicBed({ kind: "ambient", factions: ["galactic-empire"] });
    const resumed = musicDebugState();
    expect(resumed.bedKey).toBe("ambient:galactic-empire");
    expect(resumed.bed?.src).toBe(firstAmbientSrc);
    expect(resumed.bed?.paused).toBe(false);
  });

  it("skips a broken/missing battle track (e.g. stale deleted file in Empire vs CIS) and plays a working track", () => {
    const missingUrl = "/game-assets/music/battle/rebel-alliance%2Bgalactic-empire/deleted-track.ogg";
    const workingUrl = "/game-assets/music/battle/rebel-alliance%2Bgalactic-empire/working-track.ogg";
    setMusicTracksForTests([
      { url: missingUrl, name: "deleted-track", bucket: "battle", factions: ["rebel-alliance", "galactic-empire"] },
      { url: workingUrl, name: "working-track", bucket: "battle", factions: ["rebel-alliance", "galactic-empire"] },
    ]);
    failingUrls.add(missingUrl);
    vi.spyOn(Math, "random").mockReturnValue(0);

    setMusicScope("galaxy");
    setGalaxyMusicBed({ kind: "battle", factions: ["galactic-empire"], final: false });

    const firstAttempt = created.at(-1)!;
    if (firstAttempt.src === missingUrl) {
      firstAttempt.dispatchEvent(new Event("error"));
    }

    const state = musicDebugState();
    expect(state.bed).not.toBeNull();
    expect(state.bed?.paused).toBe(false);
    expect(state.bed?.src).toBe("working-track.ogg");
  });

  it("falls back to the bucket pool when a faction has no matching battle folder", () => {
    const picked = selectBedTracks(SAMPLE_CATALOG, { kind: "battle", factions: ["resistance"], final: false });
    expect(picked.length).toBeGreaterThan(0);
    expect(picked.every((t) => t.bucket === "battle")).toBe(true);

    setMusicTracksForTests(SAMPLE_CATALOG);
    setMusicScope("galaxy");
    setGalaxyMusicBed({ kind: "battle", factions: ["resistance"], final: false });
    const state = musicDebugState();
    expect(state.bed).not.toBeNull();
    expect(state.bed?.paused).toBe(false);
  });

  it("refreshes music.json and starts playing when every cached battle track fails", async () => {
    const staleUrl = "/game-assets/music/battle/rebel-alliance%2Bgalactic-empire/stale.ogg";
    const freshPath = "music/battle/rebel-alliance+galactic-empire/fresh.ogg";
    setMusicTracksForTests([
      { url: staleUrl, name: "stale", bucket: "battle", factions: ["rebel-alliance", "galactic-empire"] },
    ]);
    failingUrls.add(staleUrl);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify([freshPath]), { status: 200 })),
    );

    setMusicScope("galaxy");
    setGalaxyMusicBed({ kind: "battle", factions: ["galactic-empire"], final: false });

    created.at(-1)!.dispatchEvent(new Event("error"));
    for (let i = 0; i < 8; i++) await Promise.resolve();

    const state = musicDebugState();
    expect(state.bed).not.toBeNull();
    expect(state.bed?.paused).toBe(false);
    expect(state.bed?.src).toBe("fresh.ogg");
  });

  it("switches Empire vs CIS between ambient and battle beds through GalaxyHud", async () => {
    SessionStore.instance.clear();
    const planningView = await fixtureView("view-planning-seat0");
    const empireCisPlanning: CampaignView = {
      ...planningView,
      factions: {
        a: { ...planningView.factions.a, id: "galactic-empire", name: "Galactic Empire" },
        b: { ...planningView.factions.b, id: "separatist-alliance", name: "Separatist Alliance" },
      },
    };
    const empireCisBattle: CampaignView = {
      ...empireCisPlanning,
      phase: "battle",
      battle: { ...empireCisPlanning.battle, kind: "ready", planet: "naboo", stage: "ground" },
    };

    const port = new FakeWebSocketPort();
    const pending = ConquestSession.open({
      serverUrl: "http://127.0.0.1:9000/",
      matchID: "c",
      playerID: "0",
      credentials: "s",
      displayName: "D",
      sockets: port,
    });
    port.last.open();
    port.last.push({ type: "welcome", playerId: "0" });
    port.last.push({ type: "snapshot", version: 1, view: empireCisPlanning });
    const session = (await pending).unwrapOrElse((e) => {
      throw new Error(e);
    });

    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    setMusicScope("galaxy");

    const renderHud = async (view: CampaignView) => {
      const aggregate = aggregateOf(view);
      await act(async () => {
        root.render(
          createElement(ConquestProvider, {
            session,
            children: createElement(GalaxyHud, {
              state: aggregate.galaxy,
              campaign: aggregate.campaign,
              shopEnabled: aggregate.shopEnabled,
              shop: aggregate.shop,
              election: aggregate.election,
              selectedId: null,
              onClearSelection: vi.fn(),
              tab: "fleet",
              onTab: vi.fn(),
              locked: false,
              commandLocked: false,
              battleLive: false,
            }),
          }),
        );
      });
    };

    await renderHud(empireCisPlanning);
    expect(musicDebugState().bedKey).toBe("ambient:galactic-empire");
    expect(musicDebugState().bed?.paused).toBe(false);

    await renderHud(empireCisBattle);
    expect(musicDebugState().bedKey).toBe("battle:galactic-empire");
    expect(musicDebugState().bed?.paused).toBe(false);

    await renderHud(empireCisPlanning);
    expect(musicDebugState().bedKey).toBe("ambient:galactic-empire");
    expect(musicDebugState().bed?.paused).toBe(false);

    act(() => root.unmount());
    host.remove();
    session.dispose();
  });
});
