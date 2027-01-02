// The recent-events log, and what a loaded save does to it.
import { describe, expect, it } from "vitest";
import { EventLog } from "./EventLog.js";
import type { CampaignEvent } from "./wire/events.js";

const ended = { type: "campaignEnded" } as CampaignEvent;
const loaded = { type: "saveLoaded", name: "Before Hoth" } as CampaignEvent;

describe("a loaded save", () => {
  it("drops what happened since, and whatever was still animating", () => {
    const before = EventLog.empty().append(1, [ended, ended], 5_000, 1_000);

    const after = before.append(2, [loaded], 0, 2_000);

    expect(after.entries.map((entry) => entry.event.type)).toEqual(["saveLoaded"]);
    expect(after.playbackUntil).toBe(0);
    expect(after.loads).toBe(1);
  });

  it("keeps arrival numbers rising, so no consumer mistakes an event for an old one", () => {
    const before = EventLog.empty().append(1, [ended, ended], 0, 0);

    const after = before.append(2, [loaded], 0, 0);

    expect(after.entries[0]!.seq).toBeGreaterThan(before.entries.at(-1)!.seq);
  });

  it("counts every load, and only loads", () => {
    const log = EventLog.empty().append(1, [loaded], 0, 0).append(2, [ended], 0, 0).append(3, [loaded], 0, 0);

    expect(log.loads).toBe(2);
    expect(log.append(4, [ended], 0, 0).loads).toBe(2);
  });
});
