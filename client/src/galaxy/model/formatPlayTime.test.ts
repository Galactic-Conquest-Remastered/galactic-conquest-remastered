// Tests for the campaign play-time label.
import { describe, expect, it } from "vitest";
import { formatPlayTime } from "./CampaignViewMapper.js";

describe("formatPlayTime", () => {
  it("uses seconds, minutes, hours, then days", () => {
    expect(formatPlayTime(42)).toBe("42s");
    expect(formatPlayTime(14 * 60 + 5)).toBe("14m 05s");
    expect(formatPlayTime(3 * 3600 + 14 * 60 + 9)).toBe("3h 14m");
    expect(formatPlayTime(2 * 86400 + 3 * 3600 + 14 * 60)).toBe("2d 3h 14m");
  });

  it("treats zero and negative as 0s", () => {
    expect(formatPlayTime(0)).toBe("0s");
    expect(formatPlayTime(-5)).toBe("0s");
  });
});
