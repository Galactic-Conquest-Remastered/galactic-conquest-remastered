// Commit-time parsing for map editor number fields, with bounds taken from the galaxy schema.
import { round4 } from "./galaxyDraft";

/** Schema bounds for one number field; omitted bounds are unlimited. */
export type NumberRule = {
  /** Whole numbers only. */
  integer?: boolean;
  /** Inclusive lower bound; values below clamp up to it. */
  min?: number;
  /** Inclusive upper bound; values above clamp down to it. */
  max?: number;
  /** Must be above 0; a value at or below 0 reverts. */
  positive?: boolean;
};

/** Parses typed text on commit: reverts unreadable or non-positive input, rounds, then clamps. */
export function commitNumber(raw: string, previous: number, rule: NumberRule): number {
  const text = raw.trim();
  const parsed = Number(text);
  if (text === "" || !Number.isFinite(parsed)) return previous;
  let value = rule.integer ? Math.round(parsed) : round4(parsed);
  if (rule.min !== undefined) value = Math.max(rule.min, value);
  if (rule.max !== undefined) value = Math.min(rule.max, value);
  if (rule.positive && value <= 0) return previous;
  return value;
}
