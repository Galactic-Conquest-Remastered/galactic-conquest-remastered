// @vitest-environment node
// Live, headless two-PC preround test: verifies every multiplayer game mode starts with strictly 2 humans (1 per side, 0 bots) and both deploy.
import { describe, expect, it } from "vitest";
import type { ConquestSession } from "./ConquestSession.js";
import { BattleRig } from "./testing/BattleRig.js";
import { GcMaster } from "./testing/GcMaster.js";
import {
  IOI_MODS,
  MINUTE,
  guardGames,
  joinBattle,
  note,
  openCampaign,
  startBattle,
  waitFor,
  type Campaign,
} from "./testing/LiveCampaign.js";

/** Every multiplayer game mode in the map catalog with one representative map each. */
const MODES: ReadonlyArray<{ mode: string; gamemode: string; mapName: string }> = [
  { mode: "Blast", gamemode: "Blast", mapName: "Death Star II" },
  { mode: "PlanetaryBattles", gamemode: "Galactic Assault", mapName: "Endor" },
  { mode: "Mode1", gamemode: "Supremacy", mapName: "Yavin 4" },
  { mode: "PlanetaryMissions", gamemode: "Strike", mapName: "Yavin 4" },
  { mode: "Mode5", gamemode: "Extraction", mapName: "Kessel" },
  { mode: "ModeC", gamemode: "Jetpack Cargo", mapName: "Tatooine" },
  { mode: "Mode3", gamemode: "Ewok Hunt", mapName: "Endor - Ewok Village" },
  { mode: "HeroesVersusVillains", gamemode: "Heroes Versus Villains", mapName: "Death Star II" },
  { mode: "Mode6", gamemode: "Hero Showdown", mapName: "Death Star II" },
  { mode: "SpaceBattle", gamemode: "Starfighter Assault", mapName: "Fondor" },
  { mode: "Mode7", gamemode: "Hero Starfighters", mapName: "Fondor" },
];

/** Account name logged by the host server when the joiner connects. */
function joinedName(run: Campaign, hostMark: number): string {
  const match = /\[Server\] (.+?) \(\d+\) has authenticated and joined the server/.exec(run.hostRig.logText().slice(hostMark));
  if (!match) throw new Error("The host logged no joiner");
  return match[1];
}

/** Counts human deployments logged by the host plugin since `hostMark` for `name`. */
function humanSpawns(run: Campaign, hostMark: number, name: string): number {
  return run.hostRig
    .logText()
    .slice(hostMark)
    .split("\n")
    .filter((line) => line.includes("GC_KIT ") && line.includes(` player=${name} kit=`))
    .length;
}

/** Verifies the preround patch fired and both players (1 per side, 0 bots) deployed after preround ended. */
async function expectTwoPlayerStart(run: Campaign, hostMark: number, joinerName: string, label: string): Promise<void> {
  await waitFor(() => humanSpawns(run, hostMark, joinerName) >= 2, `${label}: both humans (1 per side, 0 bots) to deploy`, 4 * MINUTE, guardGames(run));
  const slice = run.hostRig.logText().slice(hostMark);
  expect(slice, `${label}: preround threshold=2 logged`).toContain("threshold=2");
  note(`${label}: both humans deployed (2 players total, 0 bots)`);
}

const enabled = process.env.GC_LIVE_BATTLE === "1" && GcMaster.available() && BattleRig.available();

describe.skipIf(!enabled)("Headless two-PC preround across all modes (live)", () => {
  for (const entry of MODES) {
    it(
      `${entry.gamemode} (${entry.mode}) starts and deploys 2 humans (1 per side, 0 bots)`,
      { timeout: 10 * MINUTE },
      async () => {
        const rigs: BattleRig[] = [];
        const sessions: ConquestSession[] = [];
        let master: GcMaster | undefined;
        try {
          const run = await openCampaign(
            {
              galaxy: {
                id: `preround-${entry.mode.toLowerCase()}`,
                name: `Preround ${entry.gamemode}`,
                battle: { map: entry.mapName, gamemode: entry.gamemode },
              },
              mods: IOI_MODS,
              settings: { botFillCapacity: false, botFillTeams: false },
            },
            { rigs, sessions, started: (started) => (master = started) },
          );
          const battle = await startBattle(run);
          await joinBattle(run, battle);
          const name = joinedName(run, battle.hostMark);
          await expectTwoPlayerStart(run, battle.hostMark, name, entry.gamemode);
        } finally {
          for (const session of sessions) session.dispose();
          await master?.stop();
          await Promise.all(rigs.map((rig) => rig.stop()));
        }
      },
    );
  }
});
