// Origin selection for legacy join codes and pinned TLS codes.
import { Result } from "true-myth";
import { describe, expect, it } from "vitest";
import { CampaignTransport, TlsProxyPort, UNPINNED_REMOTE_ERROR, type ProxyTarget } from "./CampaignTransport.js";

/** Records proxy opens and returns a fixed loopback origin. */
class RecordingProxy extends TlsProxyPort {
  readonly calls: { targets: readonly ProxyTarget[]; fingerprint: string }[] = [];

  constructor(private readonly origin = "http://127.0.0.1:43123") {
    super();
  }

  /** Remembers the pin and returns the loopback origin. */
  open(target: { targets: readonly ProxyTarget[]; fingerprint: string }): Promise<Result<string, string>> {
    this.calls.push(target);
    return Promise.resolve(Result.ok(this.origin));
  }

  readonly eosCalls: { peer: string; fingerprint: string }[] = [];

  /** Remembers the EOS host and returns the loopback origin. */
  openEos(target: { peer: string; fingerprint: string }): Promise<Result<string, string>> {
    this.eosCalls.push(target);
    return Promise.resolve(Result.ok(this.origin));
  }
}

describe("CampaignTransport over EOS", () => {
  const peer = "0002a1b2c3d4e5f60718293a4b5c6d7e";

  it("opens the EOS proxy for an eos: code and never dials an address", async () => {
    const proxy = new RecordingProxy();
    const resolved = await new CampaignTransport(proxy).resolve(`eos:${peer}/k3m9qx#${fingerprint}`);
    expect(resolved.isOk && resolved.value).toEqual({
      origin: "http://127.0.0.1:43123",
      matchID: "k3m9qx",
      fingerprint,
      legacyUnpinned: false,
    });
    expect(proxy.eosCalls).toEqual([{ peer, fingerprint }]);
    expect(proxy.calls).toEqual([]);
  });

  it("refuses an eos: code without a pin", async () => {
    const proxy = new RecordingProxy();
    const resolved = await new CampaignTransport(proxy).resolve(`eos:${peer}/k3m9qx`);
    expect(resolved.isErr).toBe(true);
    expect(proxy.eosCalls).toEqual([]);
  });
});

const fingerprint = "cd".repeat(32);

describe("CampaignTransport ports", () => {
  it("dials the port written in a pinned code, even 80", async () => {
    const proxy = new RecordingProxy();
    await new CampaignTransport(proxy).resolve(`host:80/k3m9qx#${fingerprint}`);
    expect(proxy.calls[0]?.targets[0]?.port).toBe(80);
  });

  it("refuses a pinned code with no port instead of dialing 443", async () => {
    const proxy = new RecordingProxy();
    const resolved = await new CampaignTransport(proxy).resolve(`host/k3m9qx#${fingerprint}`);
    expect(resolved.isErr).toBe(true);
    expect(proxy.calls).toEqual([]);
  });
});

describe("CampaignTransport", () => {
  it("keeps a legacy code to this machine on plain HTTP and flags it", async () => {
    const proxy = new RecordingProxy();
    const resolved = await new CampaignTransport(proxy).resolve("127.0.0.1:8000/k3m9qx");
    expect(resolved.isOk).toBe(true);
    if (resolved.isOk) {
      expect(resolved.value.origin).toBe("http://127.0.0.1:8000");
      expect(resolved.value.legacyUnpinned).toBe(true);
      expect(resolved.value.fingerprint).toBeNull();
    }
    expect(proxy.calls).toEqual([]);
  });

  it("refuses an unpinned code to another machine", async () => {
    const proxy = new RecordingProxy();
    const resolved = await new CampaignTransport(proxy).resolve("192.168.1.20:8000/k3m9qx");
    expect(resolved.isErr && resolved.error).toBe(UNPINNED_REMOTE_ERROR);
    expect(proxy.calls).toEqual([]);
  });

  it("treats localhost, 127.0.0.0/8, and [::1] as this machine only", () => {
    expect(["http://localhost:1", "http://127.0.0.2:1", "http://[::1]:1"].map(CampaignTransport.isLoopback)).toEqual([true, true, true]);
    expect(["http://127.0.0.1.evil.example:1", "http://10.0.0.1:1", "http://[::2]:1"].map(CampaignTransport.isLoopback)).toEqual([false, false, false]);
  });

  it("sends a pinned code through the loopback proxy", async () => {
    const proxy = new RecordingProxy();
    const resolved = await new CampaignTransport(proxy).resolve(
      `192.168.1.20:8000/k3m9qx#${fingerprint}`,
    );
    expect(resolved.isOk).toBe(true);
    if (resolved.isOk) {
      expect(resolved.value.origin).toBe("http://127.0.0.1:43123");
      expect(resolved.value.matchID).toBe("k3m9qx");
      expect(resolved.value.legacyUnpinned).toBe(false);
    }
    expect(proxy.calls).toEqual([
      { targets: [{ host: "192.168.1.20", port: 8000 }], fingerprint },
    ]);
  });

  it("dials every address of a pinned code in order, IPv6 without brackets", async () => {
    const proxy = new RecordingProxy();
    const resolved = await new CampaignTransport(proxy).resolve(
      `[2001:db8::7]:7650,203.0.113.9:7650/k3m9qx#${fingerprint}`,
    );
    expect(resolved.isOk).toBe(true);
    expect(proxy.calls).toEqual([
      {
        targets: [
          { host: "2001:db8::7", port: 7650 },
          { host: "203.0.113.9", port: 7650 },
        ],
        fingerprint,
      },
    ]);
  });

  it("refuses https with no fingerprint", async () => {
    const proxy = new RecordingProxy();
    const resolved = await new CampaignTransport(proxy).resolve(
      "https://campaign.example:8000/k3m9qx",
    );
    expect(resolved.isErr).toBe(true);
    expect(proxy.calls).toEqual([]);
  });
});
