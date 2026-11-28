// Frame rate choices for a monitor and how a saved limit maps onto them.
import { describe, expect, it } from "vitest";
import { FrameRateChoices } from "./FrameRateSetting.js";

const choices = FrameRateChoices.instance;

describe("FrameRateChoices", () => {
  it("offers the standard caps under the refresh rate, then the display rate", () => {
    expect(choices.options(144)).toEqual([30, 60, 75, 90, 120, "display"]);
    expect(choices.options(60)).toEqual([30, "display"]);
  });

  it("caps only below the display rate", () => {
    expect(choices.cap({ limit: 60, refreshHz: 144 }).isJust).toBe(true);
    expect(choices.cap({ limit: 144, refreshHz: 60 }).isNothing).toBe(true);
    expect(choices.cap({ limit: "display", refreshHz: 144 }).isNothing).toBe(true);
  });

  it("reads a cap the new monitor cannot reach as the display rate", () => {
    expect(choices.effective({ limit: 120, refreshHz: 60 })).toBe("display");
  });

  it("labels the display choice with the display's rate", () => {
    expect(choices.label("display", 165)).toBe("165 FPS");
    expect(choices.label(60, 165)).toBe("60 FPS");
  });
});
