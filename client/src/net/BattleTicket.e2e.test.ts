// @vitest-environment node
// Battle join tickets against gc-master with a fake desktop shell: participants, observers, after the battle, and a refused shell token.
import { afterEach, describe, expect, it } from "vitest";
import { BattleJoinTicket } from "./BattleJoinTicket.js";
import type { ConquestSession } from "./ConquestSession.js";
import { E2eCampaign } from "./testing/E2eCampaign.js";
import { FakeBattleShell } from "./testing/FakeBattleShell.js";
import { GcMaster } from "./testing/GcMaster.js";

/** Plans side A's first ship into an adjacent enemy planet and ends both turns, so a ground battle follows. */
async function attack(host: ConquestSession, joiner: ConquestSession): Promise<void> {
  const view = host.getSnapshot().view!;
  const ship = view.fleets.a.ships[0]!;
  const owner = new Map(view.planets.map((planet) => [planet.id, planet.owner]));
  const neighbors = view.galaxy.lanes.flatMap(([a, b]) => (a === ship.planet ? [b] : b === ship.planet ? [a] : []));
  const target = neighbors.find((planet) => owner.get(planet) === "b")!;
  await host.commands.setOrder(ship.id, target);
  await host.commands.confirmTurn();
  await joiner.commands.skipTurn();
}

describe.skipIf(!GcMaster.available())("Battle join ticket (gc-master + fake shell)", () => {
  let campaign: E2eCampaign | undefined;
  let shell: FakeBattleShell | undefined;

  afterEach(async () => {
    await campaign?.stop();
    await shell?.stop();
    campaign = undefined;
    shell = undefined;
  });

  it("gives participants the shell's server id and password, refuses observers, and ends with the battle", { timeout: 90_000 }, async () => {
    shell = await FakeBattleShell.start();
    campaign = await E2eCampaign.start({}, { kyber: { enabled: true }, hosting: { mode: "local", shellUrl: shell.url, shellToken: shell.token } });
    const { host, joiner } = await campaign.hostAndJoiner();
    const watcher = await campaign.seat("Watcher");
    await host.commands.assignSide(watcher.seat().playerID, null);
    await host.commands.start();
    await E2eCampaign.waitFor(() => host.getSnapshot().view?.phase === "planning", "planning");
    await attack(host, joiner);
    await E2eCampaign.waitFor(() => joiner.getSnapshot().view?.battle.kind === "ready", "battle server ready", 60_000);

    const participant = await BattleJoinTicket.fetch(joiner.seat());
    const observer = await BattleJoinTicket.fetch(watcher.seat());
    await host.commands.reportBattle("a", { durationSeconds: 60, players: [], used: { a: {}, b: {} } });
    await E2eCampaign.waitFor(() => joiner.getSnapshot().view?.battle.kind === "ended", "battle ended");
    const afterwards = await BattleJoinTicket.fetch(joiner.seat());

    expect(participant.isOk && participant.value).toEqual({ serverId: shell.serverId, password: shell.lastPassword });
    expect(observer.isErr && observer.error.message).toBe("Your side is not fighting this battle.");
    expect(afterwards.isErr && afterwards.error.message).toBe("No battle is running.");
    expect(shell.calls.map((call) => call.path)).toEqual(["/battle/start", "/battle/stop"]);
    expect(shell.refused).toEqual([]);
  });

  it("fails the battle server when the shell refuses the server's token", { timeout: 90_000 }, async () => {
    shell = await FakeBattleShell.start();
    campaign = await E2eCampaign.start({}, { kyber: { enabled: true }, hosting: { mode: "local", shellUrl: shell.url, shellToken: "not-the-shell-token" } });
    const { host, joiner } = await campaign.hostAndJoiner();
    await host.commands.start();
    await E2eCampaign.waitFor(() => host.getSnapshot().view?.phase === "planning", "planning");
    await attack(host, joiner);
    await E2eCampaign.waitFor(() => joiner.getSnapshot().view?.battle.kind === "failed", "battle server failed", 60_000);

    expect(shell.calls).toEqual([]);
    expect(shell.refused).toContain("/battle/start");
  });
});
