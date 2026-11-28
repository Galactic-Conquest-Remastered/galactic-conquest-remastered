// Tests for join code parsing and formatting.
import { describe, expect, it } from "vitest";
import { JoinCodes } from "./JoinCodes.js";

describe("parse", () => {
  it("parses host:port/matchID", () => {
    const r = JoinCodes.instance.parse("192.168.1.20:8000/k3m9qx");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.address).toBe("192.168.1.20:8000");
      expect(r.value.matchID).toBe("k3m9qx");
      expect(r.value.origin).toBe("http://192.168.1.20:8000");
      expect(r.value.fingerprint).toBeNull();
      expect(r.value.legacyUnpinned).toBe(true);
    }
  });

  it("strips whitespace and accepts https", () => {
    const r = JoinCodes.instance.parse(
      "  https://campaign.example.com:8000/k3m9qx  ",
    );
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.origin).toBe("https://campaign.example.com:8000");
    }
  });

  it("accepts hostname without port", () => {
    const r = JoinCodes.instance.parse("campaign.example.com/abcd");
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.address).toBe("campaign.example.com");
    }
  });

  it("rejects empty and bad match IDs", () => {
    expect(JoinCodes.instance.parse("   ").ok).toBe(false);
    expect(JoinCodes.instance.parse("host:8000/").ok).toBe(false);
    expect(JoinCodes.instance.parse("host:8000/ab").ok).toBe(false);
    expect(JoinCodes.instance.parse("host:8000/bad!id").ok).toBe(false);
  });

  it("rejects port out of range", () => {
    expect(JoinCodes.instance.parse("host:70000/abcd").ok).toBe(false);
  });
});

describe("format", () => {
  it("round-trips with parse", () => {
    const code = JoinCodes.instance.format({
      publicAddress: "192.168.1.20:8000",
      matchID: "k3m9qx",
    });
    expect(code).toBe("192.168.1.20:8000/k3m9qx");
    const r = JoinCodes.instance.parse(code);
    expect(r.ok).toBe(true);
  });

  it("pins the certificate fingerprint and forces https", () => {
    const fingerprint = "ab".repeat(32);
    const code = JoinCodes.instance.format({
      publicAddress: "192.168.1.20:8000",
      matchID: "k3m9qx",
      fingerprint: fingerprint.toUpperCase(),
    });
    expect(code).toBe(`192.168.1.20:8000/k3m9qx#${fingerprint}`);
    const r = JoinCodes.instance.parse(code);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.origin).toBe("https://192.168.1.20:8000");
      expect(r.value.fingerprint).toBe(fingerprint);
      expect(r.value.legacyUnpinned).toBe(false);
    }
    expect(JoinCodes.instance.parse("192.168.1.20:8000/k3m9qx#abcd").ok).toBe(false);
  });
});

describe("pinned ports", () => {
  const fp = "ab".repeat(32);

  it("rejects a pinned code with no port instead of defaulting to 443", () => {
    expect(JoinCodes.instance.parse(`campaign.example.com/k3m9qx#${fp}`).ok).toBe(false);
  });

  it("keeps explicit ports that URL parsing would drop", () => {
    const http80 = JoinCodes.instance.parse(`host:80/k3m9qx#${fp}`);
    expect(http80.ok && http80.value.origin).toBe("https://host:80");
    const https443 = JoinCodes.instance.parse(`https://host:443/k3m9qx#${fp}`);
    expect(https443.ok && https443.value.origin).toBe("https://host:443");
  });
});

describe("withPort", () => {
  const codes = JoinCodes.instance;

  it("replaces or appends ports without corrupting IPv6", () => {
    expect(codes.withPort("host", 9)).toBe("host:9");
    expect(codes.withPort("host:1", 9)).toBe("host:9");
    expect(codes.withPort("::1", 9)).toBe("[::1]:9");
    expect(codes.withPort("[::1]:8000", 9)).toBe("[::1]:9");
    expect(codes.withPort("[2001:db8::2]", 9)).toBe("[2001:db8::2]:9");
    expect(codes.withPort("https://h:1", 9)).toBe("https://h:9");
  });

  it("reads the port of an address", () => {
    expect(codes.splitAddress("::1").port).toBeNull();
    expect(codes.splitAddress("[::1]:8000").port).toBe(8000);
    expect(codes.splitAddress("host:0").port).toBe(0);
    expect(codes.splitAddress("host").port).toBeNull();
  });
});

describe("EOS join codes", () => {
  const peer = "0002a1b2c3d4e5f60718293a4b5c6d7e";
  const pin = "ab".repeat(32);

  it("round-trips and holds no address", () => {
    const code = JoinCodes.instance.formatEos({ peer, matchID: "k3m9qx", fingerprint: pin });
    expect(code).toBe(`eos:${peer}/k3m9qx#${pin}`);
    expect(JoinCodes.instance.isEos(code)).toBe(true);
    expect(JoinCodes.instance.parseEos(`  eos:${peer.toUpperCase()}/k3m9qx#${pin.toUpperCase()} `)).toEqual({
      ok: true,
      value: { peer, matchID: "k3m9qx", fingerprint: pin },
    });
  });

  it("requires the certificate pin and a valid host id", () => {
    expect(JoinCodes.instance.parseEos(`eos:${peer}/k3m9qx`).ok).toBe(false);
    expect(JoinCodes.instance.parseEos(`eos:1234/k3m9qx#${pin}`).ok).toBe(false);
    expect(JoinCodes.instance.parseEos(`eos:${peer}/x#${pin}`).ok).toBe(false);
    expect(() => JoinCodes.instance.formatEos({ peer: "nope", matchID: "k3m9qx", fingerprint: pin })).toThrow();
  });

  it("does not treat address codes as EOS codes", () => {
    expect(JoinCodes.instance.isEos("192.168.1.20:8000/k3m9qx")).toBe(false);
  });
});


describe("join codes with several addresses", () => {
  const pin = "ab".repeat(32);

  it("parses every address and keeps the first as the origin", () => {
    const parsed = JoinCodes.instance.parse(`[2001:db8::7]:7650,203.0.113.9:7650/k3m9qx#${pin}`);
    expect(parsed.ok && parsed.value.origin).toBe("https://[2001:db8::7]:7650");
    expect(parsed.ok && parsed.value.alternates).toEqual(["https://203.0.113.9:7650"]);
  });

  it("refuses the code when any address is bad", () => {
    expect(JoinCodes.instance.parse(`[2001:db8::7]:7650,203.0.113.9/k3m9qx#${pin}`).ok).toBe(false);
  });

  it("formats and parses back the same addresses", () => {
    const code = JoinCodes.instance.format({
      publicAddress: "[2001:db8::7]:7650",
      alternates: ["203.0.113.9:7650"],
      matchID: "k3m9qx",
      fingerprint: pin,
    });
    expect(code).toBe(`[2001:db8::7]:7650,203.0.113.9:7650/k3m9qx#${pin}`);
    expect(JoinCodes.instance.parse(code).ok).toBe(true);
  });

  it("refuses an address that would split the code", () => {
    expect(() => JoinCodes.instance.format({ publicAddress: "a:1,b:2", matchID: "k3m9qx" })).toThrow();
  });
});

describe("revealsAddress", () => {
  const pin = "ab".repeat(32);

  it("flags a code that names the host by a remote address", () => {
    expect(JoinCodes.instance.revealsAddress(`[2001:db8::7]:7650/k3m9qx#${pin}`)).toBe(true);
    expect(JoinCodes.instance.revealsAddress(`127.0.0.1:7650,203.0.113.9:7650/k3m9qx#${pin}`)).toBe(true);
  });

  it("does not flag EOS codes, codes to this machine, or bad codes", () => {
    expect(JoinCodes.instance.revealsAddress(`eos:${"0".repeat(32)}/k3m9qx#${pin}`)).toBe(false);
    expect(JoinCodes.instance.revealsAddress(`127.0.0.1:7650/k3m9qx#${pin}`)).toBe(false);
    expect(JoinCodes.instance.revealsAddress("not a code")).toBe(false);
  });
});
