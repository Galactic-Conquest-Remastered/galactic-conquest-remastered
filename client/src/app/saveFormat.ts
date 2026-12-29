// How a save reads on screen, and the name a new one starts with.

/** Longest campaign or save name the server and the desktop shell take, in characters. */
export const MAX_SAVE_NAME = 64;

const DATE = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" });
const TIME = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", hour12: true });

/** The day a save was made, in the viewer's time zone, such as `Dec 29, 2026`. */
export function formatSaveDate(savedAt: number): string {
  return DATE.format(savedAt);
}

/** The time a save was made, on a 12-hour clock in the viewer's time zone, such as `3:05 PM`. */
export function formatSaveTime(savedAt: number): string {
  // Newer ICU puts a narrow no-break space before AM/PM, which Aurebesh and condensed fonts may lack.
  return TIME.format(savedAt).replace(/[\u202f\u00a0]/g, " ");
}

/** `<campaign> - Turn N`, numbered when another save has it, short enough to be a save name. */
export function defaultSaveName(campaign: string, turn: number, taken: readonly string[]): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  for (let copy = 1; ; copy += 1) {
    const suffix = ` - Turn ${turn}${copy > 1 ? ` (${copy})` : ""}`;
    const stem = [...campaign.trim()].slice(0, MAX_SAVE_NAME - suffix.length).join("").trimEnd();
    const name = `${stem}${suffix}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}

/** The name an overridden save takes: the player's own name stays, a default one moves on to the new turn. */
export function overriddenSaveName(
  old: { name: string; turn: number },
  campaign: string,
  turn: number,
  others: readonly string[],
): string {
  const wasDefault = new RegExp(` - Turn ${old.turn}( \\(\\d+\\))?$`).test(old.name);
  return wasDefault ? defaultSaveName(campaign, turn, others) : old.name;
}
