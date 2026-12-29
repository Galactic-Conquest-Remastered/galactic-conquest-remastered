// @vitest-environment node
// Play, save, load, and play on: a whole campaign against gc-master, in singleplayer, co-op, and PvP.
import { tmpdir } from "node:os";
import { join } from "node:path";
import shippedDefaults from "@shared/config/campaign.defaults.json";
import type { Play } from "@shared/game/play.js";
import { afterEach, describe, expect, it } from "vitest";
import { HostLaunchConfigBuilder } from "../app/HostLaunchConfigBuilder.js";
import { ConquestApi } from "./ConquestApi.js";
import { ConquestSession } from "./ConquestSession.js";
import { E2eCampaign } from "./testing/E2eCampaign.js";
import { GcMaster, TEST_GALAXIES_DIR } from "./testing/GcMaster.js";
import { OpaqueJsHostClaim } from "./testing/OpaqueJsHostClaim.js";
import type { Report } from "./wire/commands.js";
import type { PlanetId, Side } from "./wire/primitives.js";
import type { CampaignView } from "./wire/view.js";

const BOOTSTRAP = "client-e2e-bootstrap-token-ok!!";
const HOST_PASSWORD = "e2e-host-password-long-enough";
/** Most turns and battles a campaign may take to reach a winner after its saves. */
const MAX_STEPS = 80;

/** One campaign being played: its server, the side the host plays, and each human's live session, the host first. */
type Table = { master: GcMaster; play: Play; side: Side; humans: ConquestSession[] };

/** The other side. */
const rival = (side: Side): Side => (side === "a" ? "b" : "a");

/** The launch config the app builds from its lobby draft, with Kyber off so the host reports each battle's winner. */
function launchConfig(play: Play, draft: Record<string, unknown>): Record<string, unknown> {
  const config = HostLaunchConfigBuilder.instance.build({
    draft: { ...shippedDefaults, galaxyId: "classic", expandedMaps: false, ...draft } as never,
    bootstrapToken: BOOTSTRAP,
    play,
  });
  return {
    ...config,
    galaxies: { userDir: TEST_GALAXIES_DIR },
    factions: { userDir: join(tmpdir(), "gc-no-factions") },
    kyber: { ...config.kyber, enabled: false },
  };
}

/** A session's current view; throws when it has none. */
function viewOf(session: ConquestSession): CampaignView {
  const view = session.getSnapshot().view;
  if (!view) throw new Error("The session has no campaign view");
  return view;
}

/** Fails the test on a refused command. */
async function accept(task: PromiseLike<{ isErr: boolean; error?: unknown }>, label: string): Promise<void> {
  const result = await task;
  if (result.isErr) throw new Error(`${label} refused: ${JSON.stringify(result.error)}`);
}

/** Waits until every human's view satisfies `done`. */
async function everyView(table: Table, done: (view: CampaignView) => boolean, label: string): Promise<void> {
  await E2eCampaign.waitFor(() => table.humans.every((human) => done(viewOf(human))), label, 30_000);
}

/**
 * Hosts and starts a campaign: the host on side A against a friend (PvP), or with a friend or alone against the AI. A
 * co-op host moves the team to side B first, so a load has a chosen side to bring back.
 */
async function newCampaign(play: Play): Promise<Table> {
  const master = await GcMaster.start(launchConfig(play, { name: "Save me", winCondition: "capital" }));
  const table: Table = { master, play, side: play === "coop" ? "b" : "a", humans: [] };
  const api = ConquestApi.forOrigin(master.origin);
  for (const name of play === "singleplayer" ? ["Host"] : ["Host", "Friend"]) {
    const joined = await api.join(master.ready.matchID, { name });
    if (joined.isErr) throw new Error(joined.error.error.message);
    if (name === "Host") {
      const claimed = await new OpaqueJsHostClaim().claimRemote(master.origin, HOST_PASSWORD, BOOTSTRAP, joined.value);
      if (claimed.isErr) throw new Error(claimed.error);
    }
    const opened = await ConquestSession.open({ serverUrl: master.origin, ...joined.value, displayName: name });
    table.humans.push(
      opened.unwrapOrElse((error) => {
        throw new Error(error);
      }),
    );
  }
  const [host, friend] = table.humans as [ConquestSession, ConquestSession?];
  await E2eCampaign.waitFor(() => host.getSnapshot().localPlayer?.isHost === true, "host flag");
  if (play === "coop") {
    await accept(host.commands.setCoopSide(table.side), "team side");
  } else {
    await accept(host.commands.switchSide("a"), "host side");
    if (friend) await accept(friend.commands.switchSide("b"), "friend side");
  }
  await accept(host.commands.start(), "start");
  await everyView(table, (view) => view.phase === "planning", "planning");
  return table;
}

/** Quits the app (every session and gc-master), then loads the save the way the app resumes it, with each stored seat. */
async function saveAndLoad(table: Table): Promise<void> {
  const seats = table.humans.map((human) => ({ seat: human.seat(), name: viewOf(human).you!.name }));
  table.humans.splice(0).forEach((human) => human.dispose());
  // The app builds the resume config from whatever its lobby draft holds now; the save's settings must win over it.
  await table.master.restartWith(launchConfig(table.play, { name: "A different draft", winCondition: "all-planets" }));
  for (const { seat, name } of seats) {
    const opened = await ConquestSession.open({ ...seat, serverUrl: table.master.origin, displayName: name });
    table.humans.push(
      opened.unwrapOrElse((error) => {
        throw new Error(`${name} could not reopen the saved campaign: ${error}`);
      }),
    );
  }
  await everyView(table, (view) => view.players.every((player) => player.connected), "everyone back");
}

/** Keys that describe a seat's link right now, not the campaign. */
const LIVE_KEYS = new Set(["serverTime", "clock", "connected", "health", "badConnection", "graceSecondsLeft"]);

/** What a save must bring back: the whole view except the wall clock and each link's live state. */
function saved(view: CampaignView): unknown {
  return JSON.parse(JSON.stringify(view, (key, value: unknown) => (LIVE_KEYS.has(key) ? undefined : value))) as unknown;
}

/** A view's saved part with a waiting battle's server state taken out, which a load deliberately resets. */
function savedBattle(view: CampaignView): unknown {
  if (view.phase !== "battle") return saved(view);
  return saved({ ...view, battle: { ...view.battle, kind: "idle", kyberError: null } });
}

/** Saves, loads, and checks that every human sees exactly the campaign they left; a timed turn waits for the host. */
async function expectSameAfterLoad(table: Table): Promise<void> {
  const before = table.humans.map((human) => savedBattle(viewOf(human)));
  const timed = viewOf(table.humans[0]!).clock?.deadline != null;
  await saveAndLoad(table);
  table.humans.forEach((human, index) => expect(savedBattle(viewOf(human))).toEqual(before[index]));
  if (!timed) return;
  const clock = viewOf(table.humans[0]!).clock!;
  expect(clock.deadline, "the loaded turn ran before the host continued").toBeNull();
  expect(clock.pausedRemainingMs).toBeGreaterThan(0);
  await accept(table.humans[0]!.commands.resumeClock(), "resume the clock");
  await everyView(table, (view) => view.clock?.deadline != null, "the clock running again");
}

/** The first lane of a shortest path from `from` to `goal`. */
function stepTo(view: CampaignView, from: PlanetId, goal: PlanetId): PlanetId {
  const first = new Map<PlanetId, PlanetId>();
  const queue: PlanetId[] = [from];
  while (queue.length > 0) {
    const at = queue.shift()!;
    for (const [a, b] of view.galaxy.lanes) {
      const next = a === at ? b : b === at ? a : null;
      if (next === null || next === from || first.has(next)) continue;
      first.set(next, first.get(at) ?? next);
      if (next === goal) return first.get(next)!;
      queue.push(next);
    }
  }
  throw new Error(`No path from ${from} to ${goal}`);
}

/** Buys the first shop row the side can still buy, if any. */
async function buySomething(session: ConquestSession): Promise<void> {
  for (const item of viewOf(session).shop?.items ?? []) {
    if ((await session.commands.buyItem(item.id)).isOk) return;
  }
}

/** Orders the host's first ship one lane toward the rival capital, returning the order. */
async function advanceOnCapital(host: ConquestSession, side: Side): Promise<{ ship: string; to: PlanetId }> {
  const view = viewOf(host);
  const capital = view.galaxy.planets.find((planet) => planet.capital === rival(side))!.id;
  const ship = view.fleets[side].ships.find((candidate) => !candidate.destroyed && candidate.planet)!;
  const to = stepTo(view, ship.planet!, capital);
  await accept(host.commands.setOrder(ship.id, to), `order ${ship.planet} -> ${to}`);
  return { ship: ship.id, to };
}

/** Ends the planning turn for every commander (the AI plays its own side) and waits for it to resolve. */
async function endTurn(table: Table): Promise<void> {
  const [host, friend] = table.humans as [ConquestSession, ConquestSession?];
  const turn = viewOf(host).turn;
  await accept(host.commands.confirmTurn(), "host end turn");
  // A co-op friend shares the host's side and its commander, so has no turn to end.
  if (friend && table.play === "pvp") await accept(friend.commands.skipTurn(), "friend end turn");
  await everyView(table, (view) => view.phase !== "planning" || view.turn > turn, `turn ${turn} to resolve`);
}

/** Has the host report the current battle's winner, with a stat line and no reinforcements used. */
async function winBattle(table: Table, winner: Side): Promise<void> {
  const host = table.humans[0]!;
  const fought = viewOf(host).battle.historyCount;
  const report: Report = {
    durationSeconds: 600,
    players: [{ player: viewOf(host).you!.id, kills: 7, assists: 2, eliminations: 5, deaths: 3, score: 900, placement: 1 }],
    used: { a: {}, b: {} },
  };
  await accept(host.commands.reportBattle(winner, report), "battle report");
  await everyView(table, (view) => view.battle.historyCount > fought, "the battle to settle");
}

/** Plays one turn or one battle: the host advances on the enemy capital and wins its battles. */
async function playOn(table: Table): Promise<void> {
  const host = table.humans[0]!;
  if (viewOf(host).phase === "battle") return winBattle(table, table.side);
  for (const human of table.humans) await buySomething(human);
  await advanceOnCapital(host, table.side);
  await endTurn(table);
}

/** Plays on until `done`, failing when the campaign never gets there. */
async function playUntil(table: Table, done: (view: CampaignView) => boolean, label: string): Promise<CampaignView> {
  for (let step = 0; step < MAX_STEPS; step++) {
    const view = viewOf(table.humans[0]!);
    if (done(view)) return view;
    if (view.phase === "gameover") break;
    await playOn(table);
  }
  throw new Error(`The campaign never reached ${label} (turn ${viewOf(table.humans[0]!).turn}, ${viewOf(table.humans[0]!).phase})`);
}

describe.skipIf(!GcMaster.available())("Saving and loading a campaign (gc-master)", () => {
  let table: Table | undefined;

  afterEach(async () => {
    table?.humans.forEach((human) => human.dispose());
    await table?.master.stop();
    table = undefined;
  });

  it.each([
    { play: "singleplayer" as Play },
    { play: "coop" as Play },
    { play: "pvp" as Play },
  ])("plays, loads mid-turn and mid-battle, and finishes a saved $play campaign", { timeout: 120_000 }, async ({ play }) => {
    table = await newCampaign(play);
    const side = table.side;
    expect(viewOf(table.humans[0]!).hosting.play).toBe(play);
    // Only singleplayer turns are untimed, so elsewhere a load must hand the clock back to the host.
    expect(viewOf(table.humans[0]!).clock?.deadline != null).toBe(play !== "singleplayer");

    // Play until a battle has been fought and the next planning turn is open.
    await playUntil(table, (view) => view.phase === "planning" && view.battle.historyCount > 0, "a first fought battle");

    // Save in the middle of a turn: a purchase made and a ship ordered, the turn not ended.
    const funds = () => viewOf(table!.humans[0]!).treasury[side]!;
    const unspent = funds();
    for (const human of table.humans) await buySomething(human);
    await E2eCampaign.waitFor(() => funds() < unspent, "the host's purchase");
    const order = await advanceOnCapital(table.humans[0]!, side);
    // A co-op friend sees the team's orders and purse too, a moment after the host's ack.
    const seen = funds();
    await everyView(
      table,
      (view) => view.you?.side !== side || (view.treasury[side] === seen && view.fleets[side].ships.some((ship) => ship.order === order.to)),
      "the order in every team view",
    );
    const turn = viewOf(table.humans[0]!).turn;
    await expectSameAfterLoad(table);
    const loaded = viewOf(table.humans[0]!);
    expect(loaded.settings.name).toBe("Save me");
    expect(loaded.settings.winCondition).toBe("capital");
    expect(loaded.hosting.play, "the load kept the mode").toBe(play);
    if (play === "coop") {
      expect(loaded.coopSide, "the load kept the team's side").toBe("b");
      expect(table.humans.map((human) => viewOf(human).you!.side)).toEqual(["b", "b"]);
    }
    expect(loaded.fleets[side].ships.find((ship) => ship.id === order.ship)?.order).toBe(order.to);
    await endTurn(table);
    expect(viewOf(table.humans[0]!).turn + (viewOf(table.humans[0]!).phase === "battle" ? 1 : 0)).toBeGreaterThan(turn);

    // Save while a battle is waiting for its result, then report it on the loaded campaign.
    const battle = await playUntil(table, (view) => view.phase === "battle", "a pending battle");
    const where = battle.battle.planet;
    const fought = battle.battle.historyCount;
    await expectSameAfterLoad(table);
    expect(viewOf(table.humans[0]!).battle.planet).toBe(where);
    // A loaded battle waits for the host to start its server again.
    expect(viewOf(table.humans[0]!).battle.kind).toBe("failed");
    await accept(table.humans[0]!.commands.retryBattleServer(), "start the battle again");
    await everyView(table, (view) => view.battle.kind === "starting", "the battle server starting again");
    await winBattle(table, side);
    expect(viewOf(table.humans[0]!).battle.historyCount).toBeGreaterThan(fought);

    // Play the loaded campaign to its end, then load the finished save.
    const over = await playUntil(table, (view) => view.phase === "gameover", "a winner");
    expect(over.winner).toBe(side);
    await expectSameAfterLoad(table);
    expect(viewOf(table.humans[0]!).winner).toBe(side);
  });
});
