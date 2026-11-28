// Tests the IOI version check behind the campaign start warning.
import { describe, expect, it } from "vitest";
import { checkIoi, SUPPORTED_IOI } from "./supportedIoi";

const patch = { name: "IOI CompatibilityPatch-20250605", version: "" };

describe("checkIoi", () => {
  it("is none without the main IOI mod, even with its patch", () => {
    expect(checkIoi([{ name: "Skin", version: "1" }, patch])).toEqual({ kind: "none" });
  });

  it("accepts the supported version", () => {
    expect(checkIoi([{ name: SUPPORTED_IOI.name, version: "7.02" }, patch])).toEqual({ kind: "supported" });
  });

  it("reports another version", () => {
    const old = { name: "IOI - Instant Online Improvements V5", version: "5.0" };
    expect(checkIoi([old])).toEqual({ kind: "other", found: old });
  });
});
