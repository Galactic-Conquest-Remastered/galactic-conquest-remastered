// Import progress text: whole percent and megabytes for the file being copied in.

/** Whole percent of `written` over `total`, or null while the total is unknown. */
export function importPercent(written: number, total: number): number | null {
  if (!(total > 0)) return null;
  return Math.max(0, Math.min(100, Math.floor((written / total) * 100)));
}

/** Megabytes with one decimal below 10 MB, whole above. */
export function megabytesLabel(bytes: number): string {
  const mb = Math.max(0, bytes) / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}
