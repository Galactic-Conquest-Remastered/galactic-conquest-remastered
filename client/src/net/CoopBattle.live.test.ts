// @vitest-environment node
// Live co-op battle on two PCs: a friend joins the host's team, gc-master's AI plays the other side, "Balance teams" puts
// one bot against each human and none beside them, and the host can surrender only once the friend has left.
// Opt in with GC_LIVE_BATTLE=1 (`npm run test:coop`). It needs EA sign-in and the campaign's mods (IOI) in the mods folder.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ConquestSession } from "./ConquestSession.js";
import { BattleRig } from "./testing/BattleRig.js";
import { GcMaster } from "./testing/GcMaster.js";
import {
  IOI_MODS,
  MINUTE,
  guardGames,
  joinBattle,
  leaveToMenu,
  logMarks,
  note,
  openCampaign,
  playMidBattle,
  startRigs,
  waitFor,
  type Campaign,
  type ReadyBattle,
} from "./testing/LiveCampaign.js";
import { readMatchConfig, withoutDoubledLines } from "./testing/MatchConfig.js";
import { humanMove } from "./testing/SingleplayerCampaign.js";

/** The ground battle every world fights. */
const BATTLE = { map: "Death Star II", gamemode: "Blast" };
/** Kills that end the Blast round: high enough that the battle is still running when the host surrenders it. */
const BLAST_SCORE_LIMIT = "200";

/** The plugin's last bot-fill line with both humans in, after `hostMark`: humans and bots by team. */
function fillLine(campaign: Campaign, hostMark: number): { h1: number; h2: number; bots: number } | null {
  const text = withoutDoubledLines(campaign.hostRig.logText().slice(hostMark));
  const last = [...text.matchAll(/gc-conquest: fill humans=2 h1=(\d+) h2=(\d+) bots=(\d+)/g)].pop();
  return last ? { h1: Number(last[1]), h2: Number(last[2]), bots: Number(last[3]) } : null;
}

/** The host orders a ship at the AI and ends the turn until a battle server is ready. */
async function startCoopBattle(campaign: Campaign): Promise<ReadyBattle> {
  const guard = guardGames(campaign);
  const marks = logMarks(campaign);
  const view = () => campaign.host.getSnapshot().view!;
  const historyBefore = view().battle.historyCount;
  for (let turn = 0; turn < 12 && view().phase === "planning"; turn++) {
    const at = view().turn;
    const move = humanMove(view());
    if (move) await campaign.host.commands.setOrder(move.ship, move.to);
    await campaign.host.commands.confirmTurn();
    await waitFor(() => view().phase === "battle" || view().turn > at, `turn ${at} to resolve`, 2 * MINUTE, guard);
  }
  const kind = () => campaign.joiner.getSnapshot().view?.battle.kind;
  await waitFor(() => kind() === "ready" || kind() === "failed", "battle server", 15 * MINUTE, guard);
  const battle = campaign.joiner.getSnapshot().view!.battle;
  if (battle.kind === "failed") throw new Error(`battle server failed: ${battle.kyberError ?? "no reason"}`);
  if (battle.stage !== "ground") throw new Error(`the first battle was fought in orbit (${battle.map} ${battle.mode}); run again`);
  note(`co-op battle ready: ${battle.map} ${battle.mode} on ${battle.planet}`);
  return { historyBefore, ...marks };
}

const enabled = process.env.GC_LIVE_BATTLE === "1" && GcMaster.available() && BattleRig.available();

describe.skipIf(!enabled)("a live co-op battle", () => {
  const sessions: ConquestSession[] = [];
  const masters: GcMaster[] = [];
  const rigs: BattleRig[] = [];
  let pair: { hostRig: BattleRig; joinerRig: BattleRig } | undefined;

  beforeAll(async () => {
    pair = await startRigs(mkdtempSync(join(tmpdir(), "gc-coop-rigs-")), { GC_BLAST_SCORE_LIMIT: BLAST_SCORE_LIMIT });
    rigs.push(pair.hostRig, pair.joinerRig);
  }, 15 * MINUTE);

  afterAll(async () => {
    for (const session of sessions) session.dispose();
    for (const master of masters) await master.stop();
    for (const rig of rigs) await rig.stop();
  });

  it("a friend fights beside the host against matching AI bots, and only a lone commander surrenders", { timeout: 60 * MINUTE }, async () => {
    if (!pair) throw new Error("The rigs did not start");
    const campaign = await openCampaign(
      {
        play: "coop",
        galaxy: { id: "headless-coop", name: "Headless co-op", battle: BATTLE },
        mods: IOI_MODS,
        settings: { botFillCapacity: false, botFillTeams: true },
        rigs: pair,
      },
      { rigs, sessions, started: (master) => masters.push(master) },
    );
    const seats = campaign.host.getSnapshot().view!.players;
    expect(seats.map((seat) => seat.side), "both PCs are on the host's side").toEqual(["a", "a"]);
    expect(campaign.host.getSnapshot().view!.hosting.play).toBe("coop");

    const battle = await startCoopBattle(campaign);
    const config = readMatchConfig(campaign.pluginDir);
    expect(config.singleplayer, "the plugin is told an AI plays a side").toBe(true);
    expect(config.botFillTeams).toBe(true);
    await joinBattle(campaign, battle);

    await waitFor(
      () => fillLine(campaign, battle.hostMark)?.bots === 2,
      "two AI bots against the two humans",
      5 * MINUTE,
      guardGames(campaign),
    );
    const fill = fillLine(campaign, battle.hostMark)!;
    expect([fill.h1, fill.h2].sort(), "both humans are on one team in the game").toEqual([0, 2]);

    await playMidBattle(campaign, battle);
    const refused = await campaign.host.commands.surrender();
    expect(refused.isErr && refused.error, "surrender is refused while the friend is connected").toEqual({
      kind: "rejected",
      reason: { code: "not-alone" },
    });

    await leaveToMenu(campaign);
    const friend = campaign.joiner.seat()!.playerID;
    campaign.joiner.dispose();
    const view = () => campaign.host.getSnapshot().view!;
    await waitFor(
      () => view().players.find((player) => player.id === friend)?.connected === false,
      "the friend to drop off the campaign",
      2 * MINUTE,
      () => {},
    );
    const surrendered = await campaign.host.commands.surrender();
    expect(surrendered.isOk, "a lone commander surrenders").toBe(true);
    await waitFor(() => view().battle.historyCount > battle.historyBefore, "the surrendered battle to settle", 2 * MINUTE, () => {});
    note(`surrendered: phase ${view().phase}`);
  });
});
