// Tests for the nxm download bar helpers.
import { describe, expect, it } from "vitest";
import { downloadPercent, megabytesLabel } from "./nxmProgress.js";

describe("downloadPercent", () => {
  it("returns the rounded percent when the total is known", () => {
    expect(downloadPercent(50, 200)).toBe(25);
    expect(downloadPercent(1, 3)).toBe(33);
  });

  it("returns null when the server sent no total size", () => {
    expect(downloadPercent(10, 0)).toBeNull();
  });

  it("clamps to 0..100", () => {
    expect(downloadPercent(300, 200)).toBe(100);
    expect(downloadPercent(0, 200)).toBe(0);
  });
});

describe("megabytesLabel", () => {
  it("formats bytes as megabytes with one decimal", () => {
    expect(megabytesLabel(12.5 * 1024 * 1024)).toBe("12.5 MB");
    expect(megabytesLabel(0)).toBe("0.0 MB");
  });
});
