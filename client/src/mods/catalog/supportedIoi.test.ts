// Tests the IOI version check behind the campaign start warning.
import { describe, expect, it } from "vitest";
import { checkIoi, SUPPORTED_IOI, hasIoiPatchFirst, ioiAbsence } from "./supportedIoi";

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

describe("hasIoiPatchFirst", () => {
  const main = { name: "IOI - Instant Online Improvements V7.02", version: "7.02" };
  const collectionPatch = { name: "IOI Collection-CompatibilityPatch-20250605", version: "" };
  const otherPatch = { name: "BFPlus-CompatibilityPatch-20261011", version: "" };

  it("is true only when IOI's own patch comes before IOI", () => {
    expect(hasIoiPatchFirst([patch, main])).toBe(true);
    expect(hasIoiPatchFirst([collectionPatch, main])).toBe(true);
    expect(hasIoiPatchFirst([main, patch])).toBe(false);
    expect(hasIoiPatchFirst([patch])).toBe(false);
    expect(hasIoiPatchFirst([main])).toBe(false);
    expect(hasIoiPatchFirst([otherPatch, main])).toBe(false);
  });
});

describe("ioiAbsence", () => {
  const main = { name: "IOI - Instant Online Improvements V7.02", version: "7.02" };

  it("names the first step still missing", () => {
    expect(ioiAbsence([patch], [{ mods: [main] }])).toBe("not-installed");
    expect(ioiAbsence([main], [])).toBe("not-collected");
    expect(ioiAbsence([main], [{ mods: [patch] }])).toBe("not-collected");
    expect(ioiAbsence([main], [{ mods: [patch] }, { mods: [main] }])).toBe("not-selected");
  });
});
