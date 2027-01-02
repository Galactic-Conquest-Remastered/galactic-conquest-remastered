// Join code parsing and formatting: <address>[,<address>…]/<campaign id>[#<cert sha-256>], or eos:<host EOS id>/<campaign id>#<cert sha-256>.
import { z } from "zod";

const MATCH_ID_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;

const FINGERPRINT_PATTERN = /^[a-f0-9]{64}$/;

/** Prefix of a join code that reaches the host through Epic's relays instead of an address. */
const EOS_PREFIX = "eos:";

/** An EOS product user id: 32 hex characters. */
const EOS_PEER_PATTERN = /^[a-f0-9]{32}$/;

/** A join code that reaches the host's master over EOS; it never holds an IP address. */
export type EosJoinCode = {
  peer: string;
  matchID: string;
  fingerprint: string;
};

export type ParseEosJoinCodeResult =
  | { ok: true; value: EosJoinCode }
  | { ok: false; error: string };

/** Zod schema for a normalized join-code match ID segment. */
export const JoinCodeSchema = z.object({
  address: z.string().min(1),
  matchID: z.string().regex(MATCH_ID_PATTERN),
  origin: z.string().url(),
  /** SHA-256 of the server certificate, or null for a legacy code. */
  fingerprint: z.string().regex(FINGERPRINT_PATTERN).nullable(),
  /** True when the code has no certificate pin. */
  legacyUnpinned: z.boolean(),
  /** Origins of the other addresses the host listens on, tried in order when `origin` does not answer. */
  alternates: z.array(z.string().url()),
});

export type JoinCode = z.infer<typeof JoinCodeSchema>;

export type ParseJoinCodeResult =
  | { ok: true; value: JoinCode }
  | { ok: false; error: string };

/** Parses, formats, and generates campaign join codes. */
export class JoinCodes {
  private static _instance: JoinCodes | undefined;

  private constructor() {}

  /** Returns the shared join-code helper instance. */
  static get instance(): JoinCodes {
    JoinCodes._instance ??= new JoinCodes();
    return JoinCodes._instance;
  }

  /** Parses a join code string into address, matchID, origin, alternate origins, and optional pin. */
  parse(code: string): ParseJoinCodeResult {
    const trimmed = this.stripJoinCodeWhitespace(code);
    if (trimmed.length === 0) {
      return { ok: false, error: "Join code is empty" };
    }
    const hash = trimmed.lastIndexOf("#");
    const pin = hash === -1 ? "" : trimmed.slice(hash);
    const body = hash === -1 ? trimmed : trimmed.slice(0, hash);
    const slash = body.lastIndexOf("/");
    const path = slash === -1 ? "" : body.slice(slash);
    const hosts = (slash === -1 ? body : body.slice(0, slash)).split(",");
    const parsed = hosts.map((host) => this.parseOne(`${host.trim()}${path}${pin}`));
    const failed = parsed.find((result) => !result.ok);
    if (failed) return failed;
    const [first, ...rest] = parsed.flatMap((result) => (result.ok ? [result.value] : []));
    if (!first) return { ok: false, error: "Join code must be <address>/<matchID>" };
    return { ok: true, value: { ...first, alternates: rest.map((value) => value.origin) } };
  }

  /** Parses a join code with exactly one address. */
  private parseOne(trimmed: string): ParseJoinCodeResult {

    const hash = trimmed.lastIndexOf("#");
    let fingerprint: string | null = null;
    let body = trimmed;
    if (hash !== -1) {
      const frag = trimmed.slice(hash + 1).trim().toLowerCase();
      if (!FINGERPRINT_PATTERN.test(frag)) {
        return { ok: false, error: "Invalid certificate fingerprint" };
      }
      fingerprint = frag;
      body = trimmed.slice(0, hash);
    }

    const slash = body.lastIndexOf("/");
    if (slash <= 0 || slash === body.length - 1) {
      return { ok: false, error: "Join code must be <address>/<matchID>" };
    }

    const matchID = body.slice(slash + 1).trim();
    if (!MATCH_ID_PATTERN.test(matchID)) {
      return { ok: false, error: "Invalid match ID" };
    }

    const { urlText, scheme } = this.withDefaultScheme(body);
    let url: URL;
    try {
      url = new URL(urlText);
    } catch {
      return { ok: false, error: "Invalid address" };
    }

    if (url.username || url.password) {
      return { ok: false, error: "Address must not include credentials" };
    }

    const explicitPort = this.explicitPort(urlText);
    if (fingerprint && explicitPort === null) {
      return { ok: false, error: "A pinned join code must include the server port" };
    }
    const resolved = this.resolveAddress(url, explicitPort);
    if (!resolved.ok) {
      return { ok: false, error: resolved.error };
    }
    const address = resolved.address;

    const pathMatch = url.pathname.replace(/^\//, "");
    if (pathMatch !== matchID) {
      return { ok: false, error: "Invalid address" };
    }

    const originScheme = fingerprint
      ? "https"
      : url.protocol === "https:"
        ? "https"
        : scheme;
    const portSuffix = explicitPort !== null ? `:${explicitPort}` : "";
    const origin = `${originScheme}://${url.hostname}${portSuffix}`;

    const parsed = JoinCodeSchema.safeParse({
      address,
      matchID,
      origin,
      fingerprint,
      legacyUnpinned: fingerprint == null,
      alternates: [],
    });
    if (!parsed.success) {
      return {
        ok: false,
        error: parsed.error.issues[0]?.message ?? "Invalid join code",
      };
    }

    return { ok: true, value: parsed.data };
  }

  /** Builds a join code from the public address, any alternate addresses, match ID, and optional cert pin. */
  format(input: {
    publicAddress: string;
    alternates?: readonly string[];
    matchID: string;
    fingerprint?: string | null;
  }): string {
    const matchID = input.matchID.trim();
    if (!MATCH_ID_PATTERN.test(matchID)) {
      throw new Error("Invalid match ID");
    }
    const addresses = [input.publicAddress, ...(input.alternates ?? [])].map((address) => address.trim());
    if (addresses.some((address) => address.length === 0 || /[,/]/.test(address.replace(/^https?:\/\//i, "")))) {
      throw new Error("Each address must be a non-empty host[:port]");
    }
    const base = `${addresses.join(",")}/${matchID}`;
    if (!input.fingerprint) return base;
    const fingerprint = input.fingerprint.trim().toLowerCase();
    if (!FINGERPRINT_PATTERN.test(fingerprint)) {
      throw new Error("Invalid certificate fingerprint");
    }
    return `${base}#${fingerprint}`;
  }

  /** True when the code names its host by an address another machine can dial, which shows the host's IP. */
  revealsAddress(code: string): boolean {
    if (this.isEos(code)) return false;
    const parsed = this.parse(code);
    if (!parsed.ok) return false;
    return [parsed.value.origin, ...parsed.value.alternates].some((origin) => !isLoopbackOrigin(origin));
  }

  /** Which campaign a code reaches: its id and certificate pin (null when unpinned); null for a malformed code. */
  identity(code: string): { matchID: string; fingerprint: string | null } | null {
    const parsed = this.isEos(code) ? this.parseEos(code) : this.parse(code);
    return parsed.ok ? { matchID: parsed.value.matchID, fingerprint: parsed.value.fingerprint } : null;
  }

  /** True when two codes reach the same campaign on a host holding the same certificate, at any address. */
  sameCampaign(first: string, second: string): boolean {
    const a = this.identity(first);
    const b = this.identity(second);
    return a !== null && b !== null && a.matchID === b.matchID && a.fingerprint === b.fingerprint;
  }

  /** True when the code reaches its host over EOS (`eos:` prefix). */
  isEos(code: string): boolean {
    return code.trim().toLowerCase().startsWith(EOS_PREFIX);
  }

  /** Parses `eos:<peer>/<matchID>#<fingerprint>`; the pin is required. */
  parseEos(code: string): ParseEosJoinCodeResult {
    const trimmed = code.trim();
    if (!this.isEos(trimmed)) return { ok: false, error: "Not an EOS join code" };
    const body = trimmed.slice(EOS_PREFIX.length);
    const hash = body.lastIndexOf("#");
    if (hash === -1) return { ok: false, error: "EOS join code is missing its certificate fingerprint" };
    const fingerprint = body.slice(hash + 1).trim().toLowerCase();
    if (!FINGERPRINT_PATTERN.test(fingerprint)) return { ok: false, error: "Invalid certificate fingerprint" };
    const slash = body.indexOf("/");
    if (slash <= 0 || slash > hash) return { ok: false, error: "Join code must be eos:<host id>/<matchID>" };
    const peer = body.slice(0, slash).trim().toLowerCase();
    if (!EOS_PEER_PATTERN.test(peer)) return { ok: false, error: "Invalid host id" };
    const matchID = body.slice(slash + 1, hash).trim();
    if (!MATCH_ID_PATTERN.test(matchID)) return { ok: false, error: "Invalid match ID" };
    return { ok: true, value: { peer, matchID, fingerprint } };
  }

  /** Builds an EOS join code; throws on a malformed part. */
  formatEos(input: EosJoinCode): string {
    const code = `${EOS_PREFIX}${input.peer.trim().toLowerCase()}/${input.matchID.trim()}#${input.fingerprint.trim().toLowerCase()}`;
    const parsed = this.parseEos(code);
    if (!parsed.ok) throw new Error(parsed.error);
    return code;
  }

  /** Splits host[:port] (optional scheme, bracketed or bare IPv6) into parts; port is null when absent. */
  splitAddress(address: string): { scheme: string; host: string; port: number | null } {
    const [, scheme = "", rest = ""] = /^((?:[a-z][a-z0-9+.-]*:\/\/)?)(.*)$/i.exec(address.trim()) ?? [];
    const portOf = (text: string | undefined): number | null =>
      text !== undefined && /^\d+$/.test(text) ? Number(text) : null;
    if (rest.startsWith("[")) {
      const close = rest.indexOf("]");
      const host = rest.slice(1, close === -1 ? undefined : close);
      return { scheme, host, port: close === -1 ? null : portOf(rest.slice(close + 2)) };
    }
    const parts = rest.split(":");
    if (parts.length === 2) return { scheme, host: parts[0] ?? "", port: portOf(parts[1]) };
    return { scheme, host: rest, port: null };
  }

  /** Replaces or appends the port of an address without corrupting IPv6 literals. */
  withPort(address: string, port: number): string {
    const { scheme, host } = this.splitAddress(address);
    return `${scheme}${host.includes(":") ? `[${host}]` : host}:${port}`;
  }

  /** The port written in an address, or null when the text has none (URL parsing hides default ports). */
  private explicitPort(urlText: string): number | null {
    const authority = /^[a-z]+:\/\/([^/]*)/i.exec(urlText)?.[1] ?? "";
    const text = /:(\d+)$/.exec(authority)?.[1];
    return text === undefined ? null : Number(text);
  }

  /** Strips outer whitespace from a pasted join code. */
  private stripJoinCodeWhitespace(code: string): string {
    return code.trim();
  }

  /** Ensures the input has an http(s) scheme for URL parsing. */
  private withDefaultScheme(code: string): {
    urlText: string;
    scheme: "http" | "https";
  } {
    const lower = code.toLowerCase();
    if (lower.startsWith("https://")) {
      return { urlText: code, scheme: "https" };
    }
    if (lower.startsWith("http://")) {
      return { urlText: code, scheme: "http" };
    }
    return { urlText: `http://${code}`, scheme: "http" };
  }

  /** Validates host and port from a parsed URL. */
  private resolveAddress(
    url: URL,
    explicitPort: number | null,
  ): { ok: true; address: string } | { ok: false; error: string } {
    const host = url.hostname;
    if (host.length === 0) {
      return { ok: false, error: "Missing host" };
    }
    if (explicitPort !== null) {
      if (explicitPort < 1 || explicitPort > 65535) {
        return { ok: false, error: "Port out of range" };
      }
      return { ok: true, address: `${host}:${explicitPort}` };
    }
    return { ok: true, address: host };
  }
}

/** True when an origin names this machine: `localhost`, `127.0.0.0/8`, or `[::1]`. */
function isLoopbackOrigin(origin: string): boolean {
  const host = new URL(origin).hostname.toLowerCase();
  return host === "localhost" || host === "[::1]" || /^127(\.\d{1,3}){3}$/.test(host);
}
