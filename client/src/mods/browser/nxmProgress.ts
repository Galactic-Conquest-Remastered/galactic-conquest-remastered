// Pure helpers for the nxm download bar: percent complete and a short megabyte label.

/** Percent of a download done (0-100), or null when the server did not send a total size. */
export function downloadPercent(received: number, total: number): number | null {
  if (!(total > 0)) return null;
  return Math.min(100, Math.max(0, Math.round((received / total) * 100)));
}

/** Formats a byte count as megabytes with one decimal, e.g. "12.5 MB". */
export function megabytesLabel(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
