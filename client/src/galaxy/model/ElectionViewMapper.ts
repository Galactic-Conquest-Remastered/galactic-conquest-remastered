// Maps the viewer side's election view (thresholds, tallies and successors come from the server) for the Command tab.
import type { Side } from "../../net/wire/primitives.js";
import type { ElectionView } from "../../net/wire/view.js";
import type { ElectionViewState } from "./types.js";

/** Builds Command tab data. */
export class ElectionViewMapper {
  private static _instance: ElectionViewMapper | undefined;

  private constructor() {}

  /** Shared election view mapper. */
  static get instance(): ElectionViewMapper {
    ElectionViewMapper._instance ??= new ElectionViewMapper();
    return ElectionViewMapper._instance;
  }

  /** Maps the election of `side`; `nowMs` is server-clock now for the ballot countdown. */
  map(election: ElectionView, side: Side, nowMs: number): ElectionViewState {
    const endsAt = election.ballotEndsAt ?? 0;
    return {
      side,
      status: election.status,
      standingCount: election.standingCount,
      standingNeed: election.standingNeed,
      eligibleVoters: election.eligibleVoters,
      ballotSecondsLeft: election.status === "ballot" && endsAt > 0 ? Math.max(0, Math.ceil((endsAt - nowMs) / 1000)) : 0,
      ballotEndsAtMs: endsAt,
      ballotTotalSeconds: election.ballotTotalSeconds,
      commanderPlayerId: election.commander,
      commanderName: election.commanderName,
      candidates: election.candidates,
      myBallotCandidateId: election.myBallot,
      canJoinBallot: election.canJoinBallot,
      petitionMinimum: election.petitionMinimum,
      teamPlayerCount: election.teamPlayerCount,
      callBlockReason: election.callBlock,
      immuneUntilTurn: election.immuneUntilTurn,
      cooldownUntilTurn: election.cooldownUntilTurn,
      trigger: "manual",
      showLiveTallies: election.showLiveTallies,
      callCutoffSeconds: election.callCutoffSeconds,
      lastResult: election.lastResult
      ? { winnerName: election.lastResult[0], winnerPlayerId: election.lastWinner ?? null, quorumMet: election.lastResult[1] }
      : null,
      handOverBlock: election.handOverBlock,
      successors: election.successors,
    };
  }
}
