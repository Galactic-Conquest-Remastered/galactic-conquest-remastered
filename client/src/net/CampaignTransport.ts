// Chooses a direct HTTP origin or a loopback proxy that pins the master certificate.
import { Result } from "true-myth";
import { JoinCodes } from "./JoinCodes.js";

/** Why an unpinned code to another machine is refused: its join password and seat would cross the network in cleartext. */
export const UNPINNED_REMOTE_ERROR =
  "This join code has no certificate pin, so it only works for a server on this computer. Ask the host for the full join code (it ends in # and 64 characters).";

export type CampaignOrigin = {
  origin: string;
  matchID: string;
  fingerprint: string | null;
  legacyUnpinned: boolean;
};

/** One address a master listens on. */
export type ProxyTarget = { host: string; port: number };

/** Opens a loopback tunnel to a pinned TLS master. */
export abstract class TlsProxyPort {
  /** Returns the loopback origin the webview should use; the tunnel dials the first of `targets` that answers. */
  abstract open(target: {
    targets: readonly ProxyTarget[];
    fingerprint: string;
  }): Promise<Result<string, string>>;

  /** Returns the loopback origin for a master behind the EOS host `peer`. */
  abstract openEos(target: { peer: string; fingerprint: string }): Promise<Result<string, string>>;
}

/** Fails pinned codes. Legacy HTTP codes never call it. */
export class DisabledTlsProxy extends TlsProxyPort {
  /** Reports that this runtime cannot pin a certificate. */
  open(): Promise<Result<string, string>> {
    return Promise.resolve(Result.err("Certificate pinning requires the desktop app."));
  }

  /** Reports that this runtime cannot reach EOS. */
  openEos(): Promise<Result<string, string>> {
    return Promise.resolve(Result.err("EOS join codes require the desktop app."));
  }
}

/** Resolves the origin fetch and Socket.IO should use. */
export class CampaignTransport {
  constructor(private readonly proxy: TlsProxyPort) {}

  /** Parses a join code and opens a proxy when it carries a fingerprint. */
  async resolve(code: string): Promise<Result<CampaignOrigin, string>> {
    if (JoinCodes.instance.isEos(code)) return this.resolveEos(code);
    const parsed = JoinCodes.instance.parse(code);
    if (!parsed.ok) return Result.err(parsed.error);
    const value = parsed.value;
    if (value.fingerprint) {
      const targets = [value.origin, ...value.alternates].map((origin) => CampaignTransport.dial(origin));
      if (targets.some((target) => target === null)) return Result.err("Join code is missing a host");
      const opened = await this.proxy.open({
        targets: targets.filter((target): target is ProxyTarget => target !== null),
        fingerprint: value.fingerprint,
      });
      if (opened.isErr) return Result.err(opened.error);
      return Result.ok({
        origin: opened.value.replace(/\/+$/, ""),
        matchID: value.matchID,
        fingerprint: value.fingerprint,
        legacyUnpinned: false,
      });
    }
    if (value.origin.startsWith("https://")) {
      return Result.err("HTTPS join code is missing a certificate fingerprint");
    }
    if (!CampaignTransport.isLoopback(value.origin)) {
      return Result.err(UNPINNED_REMOTE_ERROR);
    }
    return Result.ok({
      origin: value.origin,
      matchID: value.matchID,
      fingerprint: null,
      legacyUnpinned: true,
    });
  }

  /** Opens the EOS proxy for an `eos:` code. */
  private async resolveEos(code: string): Promise<Result<CampaignOrigin, string>> {
    const parsed = JoinCodes.instance.parseEos(code);
    if (!parsed.ok) return Result.err(parsed.error);
    const { peer, matchID, fingerprint } = parsed.value;
    const opened = await this.proxy.openEos({ peer, fingerprint });
    if (opened.isErr) return Result.err(opened.error);
    return Result.ok({
      origin: opened.value.replace(/\/+$/, ""),
      matchID,
      fingerprint,
      legacyUnpinned: false,
    });
  }

  /** True when an origin names this machine: `localhost`, `127.0.0.0/8`, or `[::1]`. */
  static isLoopback(origin: string): boolean {
    try {
      const host = new URL(origin).hostname.toLowerCase();
      return host === "localhost" || host === "[::1]" || /^127(\.\d{1,3}){3}$/.test(host);
    } catch {
      return false;
    }
  }

  /** Host (IPv6 without brackets) and port the proxy should dial for an origin URL. */
  static dial(origin: string): ProxyTarget | null {
    try {
      const url = new URL(origin);
      if (url.hostname.length === 0) return null;
      const port = url.port !== "" ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
      if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
      return { host: url.hostname.replace(/^\[(.*)\]$/, "$1"), port };
    } catch {
      return null;
    }
  }
}
