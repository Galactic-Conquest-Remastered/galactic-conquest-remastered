// Election notice facts over Rust-generated views: turn-gated call blocks and closed-ballot detection.
import { describe, expect, it } from "vitest";
import { ElectionViewMapper } from "./ElectionViewMapper.js";
import { callTooLate, callWait, closedBallot } from "./electionNotices.js";
import { fixtureView } from "./testing/fixtureViews.js";
import type { ElectionViewState } from "./types.js";

/** The mapped election of a fixture for side `a`. */
async function electionOf(name: string): Promise<ElectionViewState> {
  const view = await fixtureView(name);
  return ElectionViewMapper.instance.map(view.election!, "a", view.serverTime);
}

describe("callWait", () => {
  it("counts the turns left on immunity and cooldown", async () => {
    const idle = await electionOf("view-ballot-closed");
    expect(callWait({ ...idle, callBlockReason: "immunity", immuneUntilTurn: 5 }, 3)).toEqual({ label: "Commander immunity", turnsLeft: 2 });
    expect(callWait({ ...idle, callBlockReason: "cooldown", cooldownUntilTurn: 4 }, 3)).toEqual({ label: "Election cooldown", turnsLeft: 1 });
  });

  it("is empty when calls are not turn-gated", async () => {
    const idle = await electionOf("view-ballot-closed");
    expect(callWait({ ...idle, callBlockReason: "team-too-small" }, 3)).toBeNull();
    expect(callWait({ ...idle, callBlockReason: null }, 3)).toBeNull();
  });
});

describe("callTooLate", () => {
  it("blocks a call once the turn has less than the cutoff left, and never without a turn limit", async () => {
    const idle = await electionOf("view-ballot-closed");
    expect(idle.callCutoffSeconds).toBe(40);
    expect(callTooLate(idle, 40)).toBe(false);
    expect(callTooLate(idle, 39)).toBe(true);
    expect(callTooLate({ ...idle, callCutoffSeconds: null }, 0)).toBe(false);
  });
});

describe("closedBallot", () => {
  it("announces a ballot that closed at its deadline", async () => {
    const ballot = await electionOf("view-ballot");
    const closed = await electionOf("view-ballot-closed");
    const outcome = closedBallot(ballot, closed, ballot.ballotEndsAtMs);
    expect(outcome).toEqual({ name: "Porkins_R", quorumMet: true, keepsOffice: closed.commanderName === "Porkins_R" });
  });

  it("stays quiet for a ballot cancelled well before its deadline", async () => {
    const ballot = await electionOf("view-ballot");
    const closed = await electionOf("view-ballot-closed");
    expect(closedBallot(ballot, closed, ballot.ballotEndsAtMs - 10_000)).toBeNull();
  });

  it("stays quiet without a ballot to idle change", async () => {
    const closed = await electionOf("view-ballot-closed");
    expect(closedBallot(closed, closed, Number.MAX_SAFE_INTEGER)).toBeNull();
    expect(closedBallot(null, closed, Number.MAX_SAFE_INTEGER)).toBeNull();
  });
});
