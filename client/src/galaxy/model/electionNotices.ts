// Election facts for HUD notices: the turns a call stays blocked and the result of a ballot that just closed.
import type { ElectionViewState } from "./types.js";

/** A turn-gated block on calling a petition. */
export type CallWait = { label: string; turnsLeft: number };

/** A ballot result worth announcing once. */
export type BallotOutcome = {
  /** Winner, or the commander kept on a failed quorum. */
  name: string | null;
  quorumMet: boolean;
  /** True when the winner already holds the office. */
  keepsOffice: boolean;
};

/** Slack for clock skew when telling a closed ballot from one cancelled early. */
const CLOSE_SLACK_MS = 2000;

/** The immunity or cooldown blocking calls and the turns it has left, or null when calls are not turn-gated. */
export function callWait(election: ElectionViewState, turn: number): CallWait | null {
  if (election.callBlockReason === "immunity") {
    return { label: "Commander immunity", turnsLeft: Math.max(1, election.immuneUntilTurn - turn) };
  }
  if (election.callBlockReason === "cooldown") {
    return { label: "Election cooldown", turnsLeft: Math.max(1, election.cooldownUntilTurn - turn) };
  }
  return null;
}

/** True when the turn clock has too little left for a full ballot plus the margin, so a call would be refused. */
export function callTooLate(election: ElectionViewState, turnSecondsLeft: number): boolean {
  return election.callCutoffSeconds !== null && turnSecondsLeft < election.callCutoffSeconds;
}

/** The result when `next` shows the ballot of `previous` closed at its deadline; null otherwise (no change, or cancelled). */
export function closedBallot(
  previous: ElectionViewState | null,
  next: ElectionViewState | null,
  nowMs: number,
): BallotOutcome | null {
  if (previous?.status !== "ballot" || next?.status !== "idle" || !next.lastResult) return null;
  if (nowMs < previous.ballotEndsAtMs - CLOSE_SLACK_MS) return null;
  const { winnerName, winnerPlayerId, quorumMet } = next.lastResult;
  const keepsOffice = winnerPlayerId !== null ? winnerPlayerId === next.commanderPlayerId : winnerName !== null && winnerName === next.commanderName;
  return { name: winnerName, quorumMet, keepsOffice };
}
