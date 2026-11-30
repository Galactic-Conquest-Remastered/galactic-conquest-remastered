// Turns Nexus action errors into the inline banner the browser shows (never a blocking dialog).

/** What the banner offers: info or a plain error. */
export type NexusBanner = { kind: "info" | "error"; message: string };

/** Maps a shell error message to a banner. */
export function bannerFor(message: string): NexusBanner {
  const text = message.trim();
  return { kind: "error", message: text.length > 0 ? text : "Something went wrong talking to Nexus Mods." };
}

/** True for an https image URL; anything else is not loaded. */
export function isSafePicture(url: string | undefined): url is string {
  return url !== undefined && /^https:\/\//i.test(url);
}

/** True for an https image on a nexusmods.com host (what the server accepts as a mod thumbnail). */
export function isNexusImage(url: string | undefined): url is string {
  if (url === undefined || url.length > 512) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && /(^|\.)nexusmods\.com$/i.test(parsed.hostname);
  } catch {
    return false;
  }
}
