// Credit figures for display. Amounts are already rounded where they are computed (Economy), so this only adds separators.

/** Formats a credit amount for display with thousands separators; it never rounds. */
export function formatCredits(credits: number): string {
  return credits.toLocaleString("en-US");
}
