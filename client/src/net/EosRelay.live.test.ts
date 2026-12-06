// @vitest-environment node
// Live EOS relay on one PC: two rigs, each its own EOS player (Device ID slots), a real gc-master behind the host's
// EOS relay, and a joiner that reaches it only through Epic's relays with an `eos:` join code. Opt in with
// GC_LIVE_EOS=1 (`npm run test:eos`); it needs a debug rig, the EOS values in `.env`, and internet. No Battlefront.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { CampaignTransport } from "./CampaignTransport.js";
import { ConquestApi } from "./ConquestApi.js";
import { ConquestSession } from "./ConquestSession.js";
import { JoinCodes } from "./JoinCodes.js";
import { BattleRig, RigTlsProxyPort } from "./testing/BattleRig.js";
import { GcMaster } from "./testing/GcMaster.js";
import { OpaqueJsHostClaim } from "./testing/OpaqueJsHostClaim.js";

/** Bootstrap token that registers the host password. */
const BOOTSTRAP = "eos-relay-live-bootstrap-token!!";
/** The host's password. */
const HOST_PASSWORD = "eos-relay-live-host-password";
const MINUTE = 60_000;
/** Device ID slots of the two rigs; each is a separate EOS player on this Windows user. */
const HOST_SLOT = "rig-host";
const JOINER_SLOT = "rig-joiner";
/** A port nothing listens on, for asking the joiner rig its own EOS id. */
const UNUSED_PORT = 9;

/** Prints a timestamped progress line. */
function note(message: string): void {
  console.log(`[eos-relay ${new Date().toISOString().slice(11, 19)}] ${message}`);
}

/** Polls until `ready` holds; throws after `timeoutMs`. */
async function waitFor(ready: () => boolean | Promise<boolean>, label: string, timeoutMs: number, everyMs = 250): Promise<void> {
  const start = Date.now();
  while (!(await ready())) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timeout waiting for ${label}`);
    await new Promise((done) => setTimeout(done, everyMs));
  }
}

/** Joins a seat at `origin` and opens its live session. */
async function openSeat(origin: string, matchID: string, name: string, joinCode: string): Promise<ConquestSession> {
  const joined = await ConquestApi.forOrigin(origin).join(matchID, { name });
  if (joined.isErr) throw new Error(`${name}: ${joined.error.error.message}`);
  const opened = await ConquestSession.open({ serverUrl: origin, ...joined.value, displayName: name, joinCode });
  return opened.unwrapOrElse((error) => {
    throw new Error(`${name}: ${error}`);
  });
}

/** Starts gc-master as the app does for EOS hosting: loopback, TLS. */
function startEosMaster(): Promise<GcMaster> {
  return GcMaster.start({ ...GcMaster.config(BOOTSTRAP), server: { host: "127.0.0.1", port: 0, publicAddress: "127.0.0.1:0", tls: true } });
}

/** Hosts `master` over EOS from `rig` and opens the host's own seat as the app does; returns the seat and the eos: code. */
async function hostOverEos(rig: BattleRig, master: GcMaster, name: string): Promise<{ session: ConquestSession; joinCode: string; peer: string }> {
  const { matchID, certFingerprint, port, bindHost } = master.ready;
  if (!certFingerprint) throw new Error(`gc-master started without TLS: ${JSON.stringify(master.ready)}`);
  const peer = await rig.call<string>("eosHost", { port }, 2 * MINUTE);
  const origin = await rig.call<string>("hostProxy", { bindHost, port, fingerprint: certFingerprint });
  const joinCode = JoinCodes.instance.formatEos({ peer, matchID, fingerprint: certFingerprint });
  const session = await openSeat(origin, matchID, name, joinCode);
  const seat = session.seat()!;
  const claimed = await new OpaqueJsHostClaim().claimRemote(origin, HOST_PASSWORD, BOOTSTRAP, { matchID: seat.matchID, playerID: seat.playerID, credentials: seat.credentials });
  if (claimed.isErr) throw new Error(claimed.error);
  return { session, joinCode, peer };
}

/** Joins with `joinCode` through `rig`'s pinned proxy over EOS, as JoinFlow does. */
async function joinOverEos(rig: BattleRig, joinCode: string, name: string): Promise<ConquestSession> {
  const resolved = await new CampaignTransport(new RigTlsProxyPort(rig)).resolve(joinCode);
  if (resolved.isErr) throw new Error(`join code: ${resolved.error}`);
  return openSeat(resolved.value.origin, resolved.value.matchID, name, joinCode);
}

/** A listed campaign as the rig's `eosSearch` returns it (the listing's fields sit beside `host`). */
type Listed = { host: string; matchID: string };

/** A release `battle_rig` (with the EOS DLL beside it), for the mixed-build case; unset skips it. */
const RELEASE_RIG_BIN = process.env.GC_EOS_RELEASE_RIG_BIN;

const enabled = process.env.GC_LIVE_EOS === "1" && GcMaster.available() && BattleRig.available();

describe.skipIf(!enabled)("EOS relay between two players on one PC (live)", () => {
  const rigs: BattleRig[] = [];
  const sessions: ConquestSession[] = [];
  let master: GcMaster | undefined;

  afterAll(async () => {
    for (const session of sessions) session.dispose();
    await master?.stop();
    await Promise.all(rigs.map((rig) => rig.stop()));
  });

  it("joins with an eos: code, plays a turn, finds the listing, reconnects, and drops when the host closes", { timeout: 15 * MINUTE }, async () => {
    const work = mkdtempSync(join(tmpdir(), "gc-eos-relay-"));
    note(`work folder ${work}`);
    const hostRig = await BattleRig.start("eos-host", join(work, "host"), { eosSlot: HOST_SLOT, kyber: false });
    const joinerRig = await BattleRig.start("eos-joiner", join(work, "joiner"), { eosSlot: JOINER_SLOT, kyber: false });
    rigs.push(hostRig, joinerRig);

    // The host PC: gc-master as the app launches it for EOS hosting (loopback TLS), then the EOS relay to it.
    const config = { ...GcMaster.config(BOOTSTRAP), server: { host: "127.0.0.1", port: 0, publicAddress: "127.0.0.1:0", tls: true } };
    master = await GcMaster.start(config);
    const { matchID, certFingerprint, port, bindHost } = master.ready;
    if (!certFingerprint) throw new Error(`gc-master started without TLS: ${JSON.stringify(master.ready)}`);
    const hostPeer = await hostRig.call<string>("eosHost", { port }, 2 * MINUTE);
    note(`host signed in to EOS as ${hostPeer}; gc-master on 127.0.0.1:${port}`);

    // Two slots must be two EOS players: the same id cannot dial itself.
    const joinerPeer = await joinerRig.call<string>("eosHost", { port: UNUSED_PORT }, 2 * MINUTE);
    await joinerRig.call("eosClose");
    note(`joiner signed in to EOS as ${joinerPeer}`);
    expect(joinerPeer).not.toBe(hostPeer);

    // The host's own map reaches gc-master on loopback, as the app does.
    const hostOrigin = await hostRig.call<string>("hostProxy", { bindHost, port, fingerprint: certFingerprint });
    const joinCode = JoinCodes.instance.formatEos({ peer: hostPeer, matchID, fingerprint: certFingerprint });
    const host = await openSeat(hostOrigin, matchID, "HostPC", joinCode);
    sessions.push(host);
    const { playerID, credentials } = host.seat()!;
    const claimed = await new OpaqueJsHostClaim().claimRemote(hostOrigin, HOST_PASSWORD, BOOTSTRAP, { matchID, playerID, credentials });
    if (claimed.isErr) throw new Error(claimed.error);
    await waitFor(() => host.getSnapshot().localPlayer?.isHost === true, "host flag", MINUTE);

    // The joiner PC: the eos: code through its own pinned proxy over Epic's relays, as JoinFlow does.
    const resolved = await new CampaignTransport(new RigTlsProxyPort(joinerRig)).resolve(joinCode);
    if (resolved.isErr) throw new Error(`join code: ${resolved.error}`);
    note(`joiner proxy over EOS at ${resolved.value.origin}`);
    const joiner = await openSeat(resolved.value.origin, resolved.value.matchID, "JoinPC", joinCode);
    sessions.push(joiner);
    await waitFor(() => (host.getSnapshot().view?.players.length ?? 0) >= 2, "the host to see the joiner", MINUTE);
    note("joiner is in the campaign lobby over EOS");

    // A full turn: commands from both sides cross the relay and the turn resolves for both.
    await host.commands.switchSide("a");
    await joiner.commands.switchSide("b");
    await host.commands.start();
    await waitFor(() => joiner.getSnapshot().view?.phase === "planning", "planning on the joiner", MINUTE);
    const turn = joiner.getSnapshot().view!.turn;
    await host.commands.confirmTurn();
    await joiner.commands.skipTurn();
    await waitFor(() => (joiner.getSnapshot().view?.turn ?? 0) > turn, "the turn to resolve on the joiner", 2 * MINUTE);
    note(`turn ${turn} resolved over EOS`);

    // The public browser: the host's listing is found by the other EOS player.
    const listing = {
      name: "EOS relay live test",
      factionA: "Rebel Alliance",
      factionB: "Galactic Empire",
      planets: 20,
      players: 2,
      maxPlayers: 8,
      startedAt: Math.floor(Date.now() / 1000),
      inProgress: true,
      password: false,
      matchID,
      fingerprint: certFingerprint,
    };
    await hostRig.call("eosPublish", { listing }, 2 * MINUTE);
    await waitFor(
      async () => (await joinerRig.call<Listed[]>("eosSearch", {}, MINUTE)).some((found) => found.host === hostPeer && found.matchID === matchID),
      "the joiner to find the host's listing",
      2 * MINUTE,
      3_000,
    );
    await hostRig.call("eosUnpublish");
    note("listing found by the other player");

    // gc-master restarts behind the relay; the joiner's session comes back through EOS by itself.
    const before = joiner.getSnapshot().version;
    await master.restart();
    await waitFor(
      () => joiner.getSnapshot().status === "connected" && joiner.getSnapshot().version !== before,
      "the joiner back over EOS after the restart",
      2 * MINUTE,
    );
    note("joiner reconnected over EOS");

    // The host stops sharing: the joiner loses the campaign.
    await hostRig.call("eosClose");
    await waitFor(() => joiner.getSnapshot().status !== "connected", "the joiner to drop after the host closed", 2 * MINUTE);
    note("joiner dropped after the host closed EOS");
  });

  it("swaps roles over a live EOS connection: A hosts and B joins, then B hosts and A joins", { timeout: 15 * MINUTE }, async () => {
    const work = mkdtempSync(join(tmpdir(), "gc-eos-swap-"));
    note(`work folder ${work}`);
    const a = await BattleRig.start("eos-a", join(work, "a"), { eosSlot: "rig-a", kyber: false });
    const b = await BattleRig.start("eos-b", join(work, "b"), { eosSlot: "rig-b", kyber: false });
    rigs.push(a, b);

    const first = await startEosMaster();
    const hostedByA = await hostOverEos(a, first, "PC-A");
    sessions.push(hostedByA.session);
    const bJoined = await joinOverEos(b, hostedByA.joinCode, "PC-B");
    sessions.push(bJoined);
    await waitFor(() => (hostedByA.session.getSnapshot().view?.players.length ?? 0) >= 2, "A to see B", MINUTE);
    note("B joined A's campaign over EOS");

    // A stops hosting, as when its campaign ends; the EOS connection between the two players stays open.
    bJoined.dispose();
    hostedByA.session.dispose();
    await a.call("eosClose");
    await first.stop();

    const second = await startEosMaster();
    try {
      const hostedByB = await hostOverEos(b, second, "PC-B");
      sessions.push(hostedByB.session);
      const aJoined = await joinOverEos(a, hostedByB.joinCode, "PC-A");
      sessions.push(aJoined);
      await waitFor(() => (hostedByB.session.getSnapshot().view?.players.length ?? 0) >= 2, "B to see A", MINUTE);
      note("A joined B's campaign over the same EOS connection");
    } finally {
      await second.stop();
    }
  });

  // A release build has no Device ID slots, so its rig signs in as this Windows user's own EOS player.
  it.skipIf(!RELEASE_RIG_BIN)("connects a release build and a debug build both ways", { timeout: 15 * MINUTE }, async () => {
    const work = mkdtempSync(join(tmpdir(), "gc-eos-mixed-"));
    note(`work folder ${work}`);
    const release = await BattleRig.start("eos-release", join(work, "release"), { kyber: false, bin: RELEASE_RIG_BIN });
    const debug = await BattleRig.start("eos-debug", join(work, "debug"), { eosSlot: "rig-mixed", kyber: false });
    rigs.push(release, debug);

    for (const [host, joiner] of [[release, debug], [debug, release]] as const) {
      const master = await startEosMaster();
      try {
        const hosted = await hostOverEos(host, master, `${host.name}-host`);
        sessions.push(hosted.session);
        const joined = await joinOverEos(joiner, hosted.joinCode, `${joiner.name}-join`);
        sessions.push(joined);
        await waitFor(() => (hosted.session.getSnapshot().view?.players.length ?? 0) >= 2, `${host.name} to see ${joiner.name}`, MINUTE);
        note(`${joiner.name} joined ${host.name}'s campaign over EOS`);
        joined.dispose();
        hosted.session.dispose();
        await host.call("eosClose");
      } finally {
        await master.stop();
      }
    }
  });

  // The failure seen between two real PCs: one PC's clock ran 8 hours fast, and EOS dropped every packet both ways
  // (from about 3 hours apart) while it still reported the connection as open. A PC more than an hour off is now told
  // to fix its clock when it hosts or joins, instead of getting a connection that carries nothing.
  for (const [fault, direction] of [["clock-ahead-8h", "ahead of"], ["clock-behind-8h", "behind"]] as const) {
    it(`tells a PC whose clock is 8 h ${direction} the real time to fix it when it hosts or joins (${fault})`, { timeout: 15 * MINUTE }, async () => {
      const work = mkdtempSync(join(tmpdir(), "gc-eos-clock-"));
      note(`work folder ${work}`);
      const off = await BattleRig.start("eos-clock-off", join(work, "off"), { eosSlot: "rig-clock-off", eosFault: fault, kyber: false });
      const right = await BattleRig.start("eos-clock-right", join(work, "right"), { eosSlot: "rig-clock-right", kyber: false });
      rigs.push(off, right);
      const told = new RegExp(`clock is wrong: it is 8 h 0 min ${direction} the real time.*Time zones are not the problem.*Set time automatically`);

      await expect(off.call("eosHost", { port: UNUSED_PORT }, 2 * MINUTE)).rejects.toThrow(told);
      note(`${off.name} was told to fix its clock when it hosted`);

      const master = await startEosMaster();
      try {
        const hosted = await hostOverEos(right, master, `${right.name}-host`);
        sessions.push(hosted.session);
        await expect(joinOverEos(off, hosted.joinCode, `${off.name}-join`)).rejects.toThrow(told);
        note(`${off.name} was told to fix its clock when it joined`);
        await right.call("eosClose");
      } finally {
        await master.stop();
      }
    });
  }

  // A clock off by less than the limit still hosts and joins both ways.
  it("connects both ways when one PC's clock is 50 min off", { timeout: 15 * MINUTE }, async () => {
    const work = mkdtempSync(join(tmpdir(), "gc-eos-clock-near-"));
    note(`work folder ${work}`);
    const off = await BattleRig.start("eos-clock-near", join(work, "near"), { eosSlot: "rig-clock-near", eosFault: "clock-ahead-50m", kyber: false });
    const right = await BattleRig.start("eos-clock-near-right", join(work, "right"), { eosSlot: "rig-clock-near-right", kyber: false });
    rigs.push(off, right);

    for (const [host, joiner] of [[off, right], [right, off]] as const) {
      const master = await startEosMaster();
      try {
        const hosted = await hostOverEos(host, master, `${host.name}-host`);
        sessions.push(hosted.session);
        const joined = await joinOverEos(joiner, hosted.joinCode, `${joiner.name}-join`);
        sessions.push(joined);
        await waitFor(() => (hosted.session.getSnapshot().view?.players.length ?? 0) >= 2, `${host.name} to see ${joiner.name}`, MINUTE);
        note(`${joiner.name} joined ${host.name}'s campaign over EOS`);
        joined.dispose();
        hosted.session.dispose();
        await host.call("eosClose");
      } finally {
        await master.stop();
      }
    }
  });
});
