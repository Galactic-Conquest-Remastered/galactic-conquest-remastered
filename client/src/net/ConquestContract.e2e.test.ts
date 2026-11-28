// @vitest-environment node
// Wire contract against gc-master: real reject reasons, fast unauthorized, host-only commands, resume, and secrecy.
import { afterEach, describe, expect, it } from "vitest";
import { ConquestSession } from "./ConquestSession.js";
import { E2eCampaign } from "./testing/E2eCampaign.js";
import { GcMaster } from "./testing/GcMaster.js";

const MOD = { name: "Contract Mod", version: "1.0", nexusModId: 11, nexusFileId: 12 };

describe.skipIf(!GcMaster.available())("Conquest wire contract (gc-master)", () => {
  let campaign: E2eCampaign | undefined;

  afterEach(async () => {
    await campaign?.stop();
    campaign = undefined;
  });

  it("refuses bad credentials at once instead of timing out", { timeout: 30_000 }, async () => {
    campaign = await E2eCampaign.start();
    const host = await campaign.seat("Host");
    const started = Date.now();
    const opened = await ConquestSession.open({ ...seatOf(campaign, host), credentials: "wrong", displayName: "X" });
    expect(opened.isErr).toBe(true);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("answers a non-host's host command with not-allowed", { timeout: 30_000 }, async () => {
    campaign = await E2eCampaign.start();
    const { joiner } = await campaign.hostAndJoiner();
    const refused = await joiner.commands.editSettings({ name: "Hijacked" });
    expect(refused.isErr && refused.error).toEqual({ kind: "rejected", reason: { code: "not-allowed" } });
    expect(joiner.getSnapshot().view?.settings.name).toBe("E2E campaign");
  });

  it("delivers the host's mod list, a joiner's sync report, and a Kyber identity", { timeout: 30_000 }, async () => {
    campaign = await E2eCampaign.start();
    const { host, joiner } = await campaign.hostAndJoiner();
    expect((await host.commands.setMods([MOD])).isOk).toBe(true);
    expect((await joiner.commands.reportModSync({ synced: 1, total: 1, status: "synced" })).isOk).toBe(true);
    expect((await joiner.commands.setKyberIdentity("4242", "JoinerPersona")).isOk).toBe(true);
    const view = host.getSnapshot().view!;
    expect(view.settings.mods).toEqual([MOD]);
    expect(view.players.find((player) => player.name === "Joiner")?.modSync).toEqual({ synced: 1, total: 1, status: "synced" });
    expect(view.unsynced).not.toContain(joiner.seat().playerID);
  });

  it("acks a seat's own leave command", { timeout: 30_000 }, async () => {
    campaign = await E2eCampaign.start();
    const { joiner } = await campaign.hostAndJoiner();
    const left = await joiner.commands.leave();
    expect(left.isOk).toBe(true);
  });

  it("resumes a seat from its credentials without a new roster row", { timeout: 30_000 }, async () => {
    campaign = await E2eCampaign.start();
    const { host, joiner } = await campaign.hostAndJoiner();
    const proof = joiner.seat();
    joiner.dispose();
    const resumed = await ConquestSession.open({ ...seatOf(campaign, joiner), credentials: proof.credentials, displayName: "Joiner" });
    expect(resumed.isOk).toBe(true);
    if (resumed.isOk) resumed.value.dispose();
    expect(host.getSnapshot().view?.players).toHaveLength(2);
  });

  it("never shows one side's orders and votes to the other side or an observer", { timeout: 30_000 }, async () => {
    campaign = await E2eCampaign.start();
    const { host, joiner } = await campaign.hostAndJoiner();
    const mate = await campaign.seat("Mate");
    const watcher = await campaign.seat("Watcher");
    await mate.commands.switchSide("a");
    expect((await host.commands.start({ a: host.seat().playerID, b: null })).isOk).toBe(true);
    await E2eCampaign.waitFor(() => watcher.getSnapshot().view?.phase === "planning", "planning");
    const view = host.getSnapshot().view!;
    const ship = view.fleets.a.ships[0]!;
    const to = view.galaxy.lanes.flatMap(([a, b]) => (a === ship.planet ? [b] : b === ship.planet ? [a] : []))[0]!;
    expect((await host.commands.setOrder(ship.id, to)).isOk).toBe(true);
    expect((await mate.commands.fleetVote(ship.id, to)).isOk).toBe(true);
    const version = host.getSnapshot().version;
    await E2eCampaign.waitFor(() => joiner.getSnapshot().version >= version && watcher.getSnapshot().version >= version, "views caught up");
    for (const other of [joiner, watcher]) {
      const seen = other.getSnapshot().view!.fleets.a.ships[0]!;
      expect(seen.order).toBeNull();
      expect(seen.votes.count).toBe(0);
    }
    expect(mate.getSnapshot().view?.fleets.a.ships[0]?.votes.count).toBe(1);
  });
});

/** Connection options for an existing seat of `campaign`. */
function seatOf(campaign: E2eCampaign, session: ConquestSession) {
  const { matchID, playerID } = session.seat();
  return { serverUrl: campaign.master.origin, matchID, playerID };
}
