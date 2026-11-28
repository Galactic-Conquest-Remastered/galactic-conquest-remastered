// The paused notice names each empty side with "the" and agrees with one or two sides.
import { describe, expect, it } from "vitest";
import { pausedLine } from "./WaitingForPlayersNotice.js";

describe("pausedLine", () => {
  it("uses has for one side and each have for two", () => {
    expect(pausedLine(["Galactic Empire"])).toBe("Everything is paused until the Galactic Empire has a player.");
    expect(pausedLine(["Rebel Alliance", "Galactic Empire"])).toBe(
      "Everything is paused until the Rebel Alliance and the Galactic Empire each have a player.",
    );
  });
});
