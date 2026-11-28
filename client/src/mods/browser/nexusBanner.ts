// Turns Nexus action errors into the inline banner the browser shows (never a blocking dialog).

/** What the banner offers: info, plain error, or sign in. */
export type NexusBanner = { kind: "info" | "error" | "login"; message: string };

const LOGIN_PREFIX = "NEXUS_LOGIN_REQUIRED:";

/** True when Nexus refused a download because the player is not signed in on the site. */
export function isLoginRequiredError(message: string): boolean {
  return message.trim().startsWith(LOGIN_PREFIX);
}

/** Maps a shell error message to a banner; coded messages become guided actions. */
export function bannerFor(message: string): NexusBanner {
  const text = message.trim();
  if (isLoginRequiredError(text)) return { kind: "login", message: "Sign in to enable downloads" };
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
