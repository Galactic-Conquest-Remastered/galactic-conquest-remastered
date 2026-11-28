// Opens the Direct host's port on the home router (IPv6 pinhole, UPnP for IPv4) and reports the addresses players can dial.
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Result } from "true-myth";
import { isDevMockQuery } from "../galaxy/model/devMock.js";

/** What the router opened: addresses for the join code, best first, and what did not work. */
export type DirectReachResult = {
  addresses: string[];
  notes: string[];
};

/** Why the router offers no IPv4 address: this PC has no IPv4, no UPnP router answered, or the provider shares one. */
export type Ipv4Problem = "noIpv4" | "noRouter" | "shared";

/** This PC's addresses, found without changing the router. */
export type DirectReachProbe = {
  ipv6: string | null;
  ipv4: string | null;
  ipv4Problem: Ipv4Problem | null;
};

/** Opens the master's port on the router. The shell closes it when the master stops. */
export abstract class DirectReachPort {
  /** Opens TCP `port` for players and lists this PC's reachable `host:port` addresses. */
  abstract open(port: number): Promise<Result<DirectReachResult, string>>;

  /** Finds this PC's addresses without opening anything; null when this runtime cannot look. */
  abstract probe(): Promise<DirectReachProbe | null>;
}

/** The desktop shell's router service. */
class TauriDirectReachPort extends DirectReachPort {
  /** Asks the shell to open the router. */
  async open(port: number): Promise<Result<DirectReachResult, string>> {
    try {
      return Result.ok(await invoke<DirectReachResult>("direct_reach_open", { port }));
    } catch (error) {
      return Result.err(typeof error === "string" ? error : "Could not open the router for players.");
    }
  }

  /** Asks the shell what this PC offers. */
  async probe(): Promise<DirectReachProbe | null> {
    try {
      return await invoke<DirectReachProbe>("direct_reach_probe");
    } catch {
      return null;
    }
  }
}

/** Runtimes without the desktop shell cannot reach the router. */
class DisabledDirectReachPort extends DirectReachPort {
  /** Finds nothing, so only a typed address reaches the join code. */
  open(): Promise<Result<DirectReachResult, string>> {
    return Promise.resolve(Result.ok({ addresses: [], notes: ["Router setup needs the desktop app."] }));
  }

  /** Cannot look without the shell. */
  probe(): Promise<DirectReachProbe | null> {
    return Promise.resolve(null);
  }
}

/** Fixed documentation addresses for `?mock=1` previews (`&noipv4=1` previews a shared IPv4 address). */
class MockDirectReachPort extends DirectReachPort {
  /** Pretends both openings worked. */
  open(port: number): Promise<Result<DirectReachResult, string>> {
    return Promise.resolve(Result.ok({ addresses: [`[2001:db8::7]:${port}`, `203.0.113.9:${port}`], notes: [] }));
  }

  /** Returns the sample addresses. */
  probe(): Promise<DirectReachProbe | null> {
    const shared = new URLSearchParams(window.location.search).has("noipv4");
    return Promise.resolve({ ipv6: "2001:db8::7", ipv4: shared ? null : "203.0.113.9", ipv4Problem: shared ? "shared" : null });
  }
}

/** App-facing router setup, bound to the current runtime. */
export class DirectReach {
  private static _port: DirectReachPort | undefined;

  /** The port for this runtime. */
  static get instance(): DirectReachPort {
    DirectReach._port ??= isDevMockQuery()
      ? new MockDirectReachPort()
      : isTauri()
        ? new TauriDirectReachPort()
        : new DisabledDirectReachPort();
    return DirectReach._port;
  }

  /** Swaps the port (tests and fakes). */
  static overrideForTests(port: DirectReachPort | undefined): void {
    DirectReach._port = port;
  }
}
