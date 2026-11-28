// Credit display: real amounts with thousands separators, no extra rounding.
import { describe, expect, it } from "vitest";
import { formatCredits } from "./creditDisplay.js";

describe("formatCredits", () => {
  it("shows the real amount with separators", () => {
    expect(formatCredits(0)).toBe("0");
    expect(formatCredits(99)).toBe("99");
    expect(formatCredits(1300)).toBe("1,300");
    expect(formatCredits(1550)).toBe("1,550");
    expect(formatCredits(12000)).toBe("12,000");
  });
});
