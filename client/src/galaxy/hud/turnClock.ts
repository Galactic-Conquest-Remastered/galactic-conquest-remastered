// Turn timer math for the HUD: time left and how much of the turn's bar is filled, from server-clock facts.
import type { TurnClockView } from "../model/types.js";

/** Milliseconds left on the planning clock at `nowMs`: the frozen remainder while paused, 0 without a time limit. */
export function turnMsLeft(clock: TurnClockView, nowMs: number): number {
  if (clock.pausedRemainingMs !== null) return clock.pausedRemainingMs;
  if (clock.deadlineMs !== null) return Math.max(0, clock.deadlineMs - nowMs);
  return 0;
}

/** Share of the turn already used (0 to 1), so the bar continues from where it is after any snapshot. */
export function turnBarFill(clock: TurnClockView, nowMs: number): number {
  if (clock.lengthSeconds <= 0) return 0;
  const used = 1 - turnMsLeft(clock, nowMs) / (clock.lengthSeconds * 1000);
  return Math.min(1, Math.max(0, used));
}

/** True when the turn has no time limit, so the HUD shows no countdown. */
export function turnUntimed(clock: TurnClockView): boolean {
  return clock.lengthSeconds <= 0;
}
