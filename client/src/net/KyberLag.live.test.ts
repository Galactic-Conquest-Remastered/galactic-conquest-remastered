// @vitest-environment node
// Live, headless lag check of our Kyber.dll and plugin with a remote player connected: a Direct campaign's Blast battle
// (bots, both sides' unlock masks) runs with GC_TICK_STATS=1 on both games, and after the joiner settles in, about
// 95 s (three of the plugin's 30 s resends) of `[GCTick]` windows must hold the tick rate, keep every frame gap short,
// and keep each GC hook inside its time budget. Opt in with GC_LIVE_BATTLE=1 (`npm run test:lag`); it needs EA sign-in,
// IOI in the mods folder, and two games on this PC (both games share this PC's CPU and GPU).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ConquestSession } from "./ConquestSession.js";
import { BattleRig } from "./testing/BattleRig.js";
import { GcMaster } from "./testing/GcMaster.js";
import {
  IOI_MODS,
  MINUTE,
  battleOver,
  joinBattle,
  leaveToMenu,
  note,
  openCampaign,
  startBattle,
  waitForBattleEnd,
  waitForHostAtMenu,
  watchGames,
  type Campaign,
} from "./testing/LiveCampaign.js";

/** A Blast world; 40 kills keeps the battle going through the measured window. */
const GALAXY = { id: "headless-lag", name: "Headless lag", battle: { map: "Death Star II", gamemode: "Blast" } };
const TICK_ENV = { GC_TICK_STATS: "1" };
/** Time after the joiner is in, so its level load is not measured. */
const SETTLE_MS = 20_000;
/** The measured stretch: three of the plugin's 30 s full resends, plus margin. */
const WINDOW_MS = 95_000;
/** Lag limits from the measured baseline (knowledge/battlefront-live-testing.md): the host held 30 Hz with worst frames of
 * 34-37 ms, and the resend hitch this guards against was 120-170 ms. */
const MIN_FPS = 25;
const MAX_GAP_MS = 100;
/** Most time one GC hook may take per 10 s window (1%); the star card UI regression it guards against took about 480 ms. */
const PROBE_BUDGET_MS = 100;
/** Fewest 10 s windows a game must log in the measured stretch. */
const MIN_WINDOWS = 7;

/** One 10 s `[GCTick]` summary: frame rate and longest gap of the server and client frames. */
type TickWindow = { serverFps: number; serverGapMs: number; clientFps: number; clientGapMs: number };
/** One probe's 10 s totals. */
type ProbeTotals = { name: string; totalMs: number; calls: number; maxMs: number };

/** The 10 s tick summaries in `text`. */
function tickWindows(text: string): TickWindow[] {
  const pattern = /\[GCTick\] server fps=([\d.]+) maxGapMs=([\d.]+).*\| client fps=([\d.]+) maxGapMs=([\d.]+)/g;
  return [...text.matchAll(pattern)].map((match) => ({
    serverFps: Number(match[1]),
    serverGapMs: Number(match[2]),
    clientFps: Number(match[3]),
    clientGapMs: Number(match[4]),
  }));
}

/** Every probe total of every 10 s window in `text`. */
function probeTotals(text: string): ProbeTotals[] {
  const lines = text.split(/\r?\n/).filter((line) => line.includes("[GCTick] probes per 10s"));
  return lines.flatMap((line) =>
    [...line.matchAll(/ (\w+)=([\d.e+-]+)ms\/(\d+)\/max([\d.e+-]+)/g)].map((match) => ({
      name: match[1],
      totalMs: Number(match[2]),
      calls: Number(match[3]),
      maxMs: Number(match[4]),
    })),
  );
}

/** The `[GCTick] gap` lines (frames 300 ms or more late) in `text`. */
function longGaps(text: string): string[] {
  return text.split(/\r?\n/).filter((line) => line.includes("[GCTick] gap "));
}

/** Checks one game's measured stretch: rate and gaps of the frame `side` runs, no long gap, each probe in budget. */
function expectNoLag(label: string, text: string, side: "server" | "client"): void {
  const windows = tickWindows(text);
  note(`${label}: ${windows.length} windows; ${side} fps ${windows.map((w) => (side === "server" ? w.serverFps : w.clientFps).toFixed(1)).join(" ")}; worst gaps ${windows.map((w) => (side === "server" ? w.serverGapMs : w.clientGapMs).toFixed(0)).join(" ")} ms`);
  expect(windows.length, `${label}: [GCTick] windows (is GC_TICK_STATS on?)`).toBeGreaterThanOrEqual(MIN_WINDOWS);
  for (const window of windows) {
    const fps = side === "server" ? window.serverFps : window.clientFps;
    const gap = side === "server" ? window.serverGapMs : window.clientGapMs;
    expect(fps, `${label}: ${side} frames per second`).toBeGreaterThanOrEqual(MIN_FPS);
    expect(gap, `${label}: worst ${side} frame gap (ms)`).toBeLessThanOrEqual(MAX_GAP_MS);
  }
  expect(longGaps(text), `${label}: frames 300 ms or more late`).toEqual([]);
  const probes = probeTotals(text);
  const worst = new Map<string, ProbeTotals>();
  for (const probe of probes) if (probe.totalMs > (worst.get(probe.name)?.totalMs ?? -1)) worst.set(probe.name, probe);
  note(`${label}: heaviest window per probe ${[...worst.values()].map((p) => `${p.name}=${p.totalMs.toFixed(1)}ms/${p.calls}`).join(" ")}`);
  for (const probe of worst.values()) expect(probe.totalMs, `${label}: ${probe.name} ms per 10 s`).toBeLessThanOrEqual(PROBE_BUDGET_MS);
}

const enabled = process.env.GC_LIVE_BATTLE === "1" && GcMaster.available() && BattleRig.available();

describe.skipIf(!enabled)("Kyber lag with a remote player connected (live)", () => {
  const rigs: BattleRig[] = [];
  const sessions: ConquestSession[] = [];
  const masters: GcMaster[] = [];
  let run: Campaign | undefined;

  beforeAll(async () => {
    run = await openCampaign(
      { galaxy: GALAXY, mods: IOI_MODS, hostEnv: { ...TICK_ENV, GC_BLAST_SCORE_LIMIT: "40" }, joinerEnv: TICK_ENV },
      { rigs, sessions, started: (master) => masters.push(master) },
    );
  }, 15 * MINUTE);

  afterAll(async () => {
    for (const session of sessions) session.dispose();
    for (const master of masters) await master.stop();
    await Promise.all(rigs.map((rig) => rig.stop()));
  });

  it("holds the host's tick and the joiner's frames through three full resends", { timeout: 45 * MINUTE }, async () => {
    if (!run) throw new Error("The campaign did not open");
    const battle = await startBattle(run);
    await joinBattle(run, battle);
    await watchGames(run, SETTLE_MS, "the joiner to settle in");
    const hostFrom = run.hostRig.logText().length;
    const joinerFrom = run.joinerRig.logText().length;
    await watchGames(run, WINDOW_MS, "the measured stretch");
    const hostText = run.hostRig.logText().slice(hostFrom);
    const joinerText = run.joinerRig.logText().slice(joinerFrom);

    const resends = hostText.split(/\r?\n/).filter((line) => /gc-conquest: sent \d+ GCR line\(s\)/.test(line));
    note(`host sent ${resends.length} GCR batch(es) in the stretch`);
    expect(resends.length, "the plugin's 30 s resends ran in the measured stretch").toBeGreaterThanOrEqual(2);
    expect(battleOver(run, battle.historyBefore), "the battle ended before the stretch was measured").toBe(false);

    // A listen server runs its server and client frames in one loop, so the host's server tick is the lag players feel.
    expectNoLag("host", hostText, "server");
    expectNoLag("joiner", joinerText, "client");

    await waitForBattleEnd(run, battle.historyBefore);
    await leaveToMenu(run);
    await waitForHostAtMenu(run, battle.hostMark);
  });
});
