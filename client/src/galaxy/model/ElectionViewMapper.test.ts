// Election mapping over Rust-generated views: thresholds as sent, ballot countdown, and closed-ballot tallies.
import { describe, expect, it } from "vitest";
import { ElectionViewMapper } from "./ElectionViewMapper.js";
import { fixtureView } from "./testing/fixtureViews.js";

describe("ElectionViewMapper", () => {
  it("keeps the server's petition threshold and team size", async () => {
    const view = await fixtureView("view-petition");
    const election = ElectionViewMapper.instance.map(view.election!, "a", view.serverTime);
    expect(election).toMatchObject({ status: "petition", standingCount: 1, standingNeed: 2, teamPlayerCount: 3, callBlockReason: "active" });
  });

  it("counts the ballot down against the server clock and shows live counts", async () => {
    const view = await fixtureView("view-ballot");
    const endsAt = view.election!.ballotEndsAt!;
    const election = ElectionViewMapper.instance.map(view.election!, "a", endsAt - 9_200);
    expect(election.ballotSecondsLeft).toBe(10);
    expect(election.myBallotCandidateId).toBe("3");
    expect(election.showLiveTallies).toBe(true);
    expect(election.candidates.map((candidate) => [candidate.id, candidate.votesVisible])).toEqual([["0", 0], ["2", 0], ["3", 1]]);
  });

  it("shows tallies and the winner once the ballot closed", async () => {
    const view = await fixtureView("view-ballot-closed");
    const election = ElectionViewMapper.instance.map(view.election!, "a", view.serverTime);
    expect(election.showLiveTallies).toBe(true);
    expect(election.lastResult).toMatchObject({ winnerName: "Porkins_R", quorumMet: true });
    expect(election.lastResult?.winnerPlayerId).toBeTruthy();
    expect(election.candidates.find((candidate) => candidate.id === "3")?.votesVisible).toBe(2);
  });
});
