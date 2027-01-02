// @vitest-environment node
// Socket lifecycle against gc-master: command bursts, removal, server restart, and every live frame matching the wire types.
import { afterEach, describe, expect, it } from "vitest";
import type { z } from "zod";
import { ConquestSession } from "./ConquestSession.js";
import { E2eCampaign } from "./testing/E2eCampaign.js";
import { GcMaster } from "./testing/GcMaster.js";
import { RecordingWebSocketPort } from "./testing/RecordingWebSocketPort.js";
import { ServerMsgSchema } from "./wire/messages.js";

/** Frames whose parse fails or drops a field the server sent. */
function driftingFrames(frames: readonly string[]): string[] {
  return frames.filter((text) => {
    const raw: unknown = JSON.parse(text);
    const parsed = (ServerMsgSchema as z.ZodType).safeParse(raw);
    return !parsed.success || JSON.stringify(sortKeys(parsed.data)) !== JSON.stringify(sortKeys(raw));
  });
}

/** A deep copy with object keys sorted, so key order does not count as drift. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  return Object.fromEntries(Object.keys(record).sort().map((key) => [key, sortKeys(record[key])]));
}

/** One planet one hyperlane from `planet`. */
function neighbor(session: ConquestSession, planet: string): string {
  const lanes = session.getSnapshot().view!.galaxy.lanes;
  return lanes.flatMap(([a, b]) => (a === planet ? [b] : b === planet ? [a] : []))[0]!;
}

describe.skipIf(!GcMaster.available())("Conquest socket lifecycle (gc-master)", () => {
  let campaign: E2eCampaign | undefined;

  afterEach(async () => {
    await campaign?.stop();
    campaign = undefined;
  });

  it("answers every command of a 60-command burst without a flood close", { timeout: 30_000 }, async () => {
    campaign = await E2eCampaign.start();
    const { host } = await campaign.hostAndJoiner();

    const results = await Promise.all(Array.from({ length: 60 }, (_, i) => host.commands.editSettings({ name: `Burst ${i}` })));

    expect(results.filter((result) => result.isErr)).toEqual([]);
    expect(host.getSnapshot().view?.settings.name).toBe("Burst 59");
  });

  it("closes a kicked seat for good and refuses its old credentials", { timeout: 30_000 }, async () => {
    campaign = await E2eCampaign.start();
    const { host, joiner } = await campaign.hostAndJoiner();
    const proof = joiner.seat();

    expect((await host.commands.kick(proof.playerID)).isOk).toBe(true);
    await E2eCampaign.waitFor(() => joiner.getSnapshot().closedReason === "removed", "joiner removed");
    const reopened = await ConquestSession.open({ serverUrl: proof.origin, ...proof, displayName: "Joiner" });

    expect(reopened.isErr && reopened.error).toContain("refused this seat");
  });

  it("reconnects by itself after the server restarts and accepts commands again", { timeout: 60_000 }, async () => {
    campaign = await E2eCampaign.start();
    const { joiner } = await campaign.hostAndJoiner();
    // The kill may come before the last save, so the reloaded version says nothing; the drop and the return do.
    let dropped = false;
    const stop = joiner.subscribe(() => {
      dropped ||= joiner.getSnapshot().status !== "connected";
    });

    await campaign.master.restart();
    await E2eCampaign.waitFor(() => dropped && joiner.getSnapshot().status === "connected", "joiner back on the restarted server", 20_000);
    stop();

    expect(joiner.getSnapshot().closedReason).toBeNull();
    expect((await joiner.commands.switchSide("a")).isOk).toBe(true);
  });

  it("keeps a resumed host seat host after a server restart, with no second login", { timeout: 60_000 }, async () => {
    campaign = await E2eCampaign.start();
    const { host } = await campaign.hostAndJoiner();
    const proof = host.seat();
    host.dispose();

    await campaign.master.restartWith();
    const resumed = await ConquestSession.open({ serverUrl: proof.origin, ...proof, displayName: "Host" });
    const session = resumed.unwrapOrElse((error) => {
      throw new Error(error);
    });

    expect(session.getSnapshot().localPlayer?.isHost).toBe(true);
    expect((await session.commands.editSettings({ name: "Resumed host" })).isOk).toBe(true);
    session.dispose();
  });

  it("takes new bot, payout and timer settings on a started campaign loaded from its save, and keeps them", { timeout: 60_000 }, async () => {
    campaign = await E2eCampaign.start();
    const { host } = await campaign.hostAndJoiner();
    expect((await host.commands.start()).isOk).toBe(true);
    const proof = host.seat();
    host.dispose();
    // Restarts the server on the same save and reopens the host seat; a graceful stop writes the last save first.
    const reload = async () => {
      await campaign!.master.restartWith();
      const opened = await ConquestSession.open({ serverUrl: proof.origin, ...proof, displayName: "Host" });
      return opened.unwrapOrElse((error) => {
        throw new Error(error);
      });
    };

    const loaded = await reload();
    expect(loaded.getSnapshot().view?.phase).not.toBe("lobby");
    const changed = { botAim: 1, enemyBotAim: 5, aiIncomePercent: 400, botFillTeams: true, botFillCapacity: false, comebackAfterLosses: 1 };
    const rules = { lossReward: 0.9, turnSeconds: 90, respawnTurns: 3 };
    expect((await loaded.commands.editSettings({ ...changed, gameplay: rules })).isOk).toBe(true);
    loaded.dispose();
    const again = await reload();

    expect(again.getSnapshot().view?.settings).toMatchObject({ ...changed, gameplay: rules });
    again.dispose();
  });

  it("parses every live frame of a played turn without dropping a field",{ timeout: 60_000 }, async () => {
    campaign = await E2eCampaign.start({ battleCheats: true });
    const hostPort = new RecordingWebSocketPort();
    const joinerPort = new RecordingWebSocketPort();
    const host = await campaign.seat("Host", hostPort);
    await campaign.becomeHost(host);
    const joiner = await campaign.seat("Joiner", joinerPort);
    const mate = await campaign.seat("Mate");
    await host.commands.switchSide("a");
    await mate.commands.switchSide("a");
    await joiner.commands.switchSide("b");
    await host.commands.start({ a: host.seat().playerID, b: joiner.seat().playerID });
    await E2eCampaign.waitFor(() => joiner.getSnapshot().view?.phase === "planning", "planning");
    const ship = host.getSnapshot().view!.fleets.a.ships[0]!;
    const to = neighbor(host, ship.planet!);
    await mate.commands.shopVote("trooper");
    await mate.commands.fleetVote(ship.id, to);
    await mate.commands.callElection();
    await host.commands.buyItem("gun-tier");
    await host.commands.setOrder(ship.id, to);
    await host.commands.confirmTurn();
    await joiner.commands.skipTurn();
    const view = () => host.getSnapshot().view!;
    await E2eCampaign.waitFor(() => view().turn >= 2 || view().phase === "battle", "the turn to resolve", 30_000);
    if (view().phase === "battle") expect((await host.commands.winBattle()).isOk).toBe(true);
    await E2eCampaign.waitFor(() => view().turn >= 2, "turn 2", 30_000);

    expect(hostPort.frames.length).toBeGreaterThan(10);
    expect(driftingFrames([...hostPort.frames, ...joinerPort.frames])).toEqual([]);
  });
});

describe.skipIf(!GcMaster.available())("gc-master shutdown", () => {
  it("exits on its own once the desktop shell closes its stdin", { timeout: 30_000 }, async () => {
    const master = await GcMaster.start(GcMaster.config("bootstrap-token-0123456789"));

    const exited = await master.closeStdin();
    await master.stop();

    expect(exited).toBe(true);
  });
});
