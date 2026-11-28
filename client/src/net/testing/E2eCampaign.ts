// Node-only e2e helper: one gc-master campaign with seats joined over HTTP and their live sessions.
import { ConquestApi } from "../ConquestApi.js";
import { ConquestSession } from "../ConquestSession.js";
import { OpaqueJsHostClaim } from "./OpaqueJsHostClaim.js";
import type { WebSocketPort } from "../WebSocketPort.js";
import { GcMaster } from "./GcMaster.js";

/** Bootstrap token the e2e configs register the host with. */
const BOOTSTRAP = "client-e2e-bootstrap-token-ok!!";
/** Host password the e2e host logs in with. */
const HOST_PASSWORD = "e2e-host-password-long-enough";

/** A running campaign and every session opened against it. */
export class E2eCampaign {
  private readonly sessions: ConquestSession[] = [];

  private constructor(readonly master: GcMaster) {}

  /** Starts gc-master with `campaign` settings and any top-level config `overrides` (such as `kyber` or `hosting`). */
  static async start(campaign: Record<string, unknown> = {}, overrides: Record<string, unknown> = {}): Promise<E2eCampaign> {
    return new E2eCampaign(await GcMaster.start({ ...GcMaster.config(BOOTSTRAP, campaign), ...overrides }));
  }

  /** HTTP client for the campaign's server. */
  get api(): ConquestApi {
    return ConquestApi.forOrigin(this.master.origin);
  }

  /** Joins a seat over HTTP and opens its socket (through `sockets` when given); throws on any refusal. */
  async seat(name: string, sockets?: WebSocketPort): Promise<ConquestSession> {
    const joined = await this.api.join(this.master.ready.matchID, { name });
    if (joined.isErr) throw new Error(joined.error.error.message);
    const opened = await ConquestSession.open({
      serverUrl: this.master.origin,
      matchID: joined.value.matchID,
      playerID: joined.value.playerID,
      credentials: joined.value.credentials,
      displayName: name,
      sockets,
    });
    const session = opened.unwrapOrElse((error) => {
      throw new Error(error);
    });
    this.sessions.push(session);
    return session;
  }

  /** Registers the host password and logs `session`'s seat in as host; throws on failure. */
  async becomeHost(session: ConquestSession): Promise<void> {
    const { matchID, playerID, credentials } = session.seat();
    const claimed = await new OpaqueJsHostClaim().claimRemote(this.api.origin, HOST_PASSWORD, BOOTSTRAP, { matchID, playerID, credentials });
    if (claimed.isErr) throw new Error(claimed.error);
    await E2eCampaign.waitFor(() => session.getSnapshot().localPlayer?.isHost === true, "host flag in the view");
  }

  /** A host on side A and a joiner on side B, both connected, still in the lobby. */
  async hostAndJoiner(): Promise<{ host: ConquestSession; joiner: ConquestSession }> {
    const host = await this.seat("Host");
    await this.becomeHost(host);
    const joiner = await this.seat("Joiner");
    await host.commands.switchSide("a");
    await joiner.commands.switchSide("b");
    return { host, joiner };
  }

  /** Closes every session and stops the server. */
  async stop(): Promise<void> {
    for (const session of this.sessions.splice(0)) session.dispose();
    await this.master.stop();
  }

  /** Polls until `ready` holds; throws after `timeoutMs`. */
  static async waitFor(ready: () => boolean, label: string, timeoutMs = 10_000): Promise<void> {
    const start = Date.now();
    while (!ready()) {
      if (Date.now() - start > timeoutMs) throw new Error(`Timeout waiting for ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}
