// Generates and validates unique campaign names against existing saves on this PC.

/** Normalizes a campaign name for case-insensitive uniqueness comparisons. */
function normalizeName(name: string): string {
  return name.trim().toLowerCase();
}

/** Returns true when `name` matches any saved campaign name (case-insensitive). */
export function isCampaignNameTaken(
  name: string,
  existingNames: Iterable<string>,
): boolean {
  const target = normalizeName(name);
  if (!target) return false;
  for (const existing of existingNames) {
    if (normalizeName(existing) === target) return true;
  }
  return false;
}

/** Picks the first unused campaign name ("New campaign", "New campaign 2", ...). */
export function nextUniqueCampaignName(
  existingNames: Iterable<string>,
  base = "New campaign",
): string {
  const used = new Set<string>();
  for (const name of existingNames) {
    const key = normalizeName(name);
    if (key) used.add(key);
  }
  if (!used.has(normalizeName(base))) return base;
  let count = 2;
  while (used.has(normalizeName(`${base} ${count}`))) {
    count += 1;
  }
  return `${base} ${count}`;
}
