// The singleplayer pause menu pauses the planning clock once, re-pauses a new clock, and resumes once.
import { describe, expect, it } from "vitest";
import { PauseClockSync } from "./PauseClockSync.js";

/** A sync whose sent commands are recorded in order. */
function recorder() {
  const sent: string[] = [];
  const sync = new PauseClockSync({ pause: () => sent.push("pause"), resume: () => sent.push("resume") });
  return { sync, sent };
}

describe("PauseClockSync", () => {
  it("pauses when the menu opens and resumes once when it closes", () => {
    const { sync, sent } = recorder();
    sync.update(false, "3:planning");
    sync.update(true, "3:planning");
    sync.update(true, "3:planning");
    sync.update(false, "3:planning");
    sync.update(false, "3:planning");
    expect(sent).toEqual(["pause", "resume"]);
  });

  it("pauses again when a new planning clock starts under the open menu", () => {
    const { sync, sent } = recorder();
    sync.update(true, "3:resolving");
    sync.update(true, "4:planning");
    sync.update(false, "4:planning");
    expect(sent).toEqual(["pause", "pause", "resume"]);
  });

  it("never pauses when the caller does not want it (multiplayer)", () => {
    const { sync, sent } = recorder();
    sync.update(false, "1:planning");
    sync.update(false, "2:planning");
    expect(sent).toEqual([]);
  });
});
