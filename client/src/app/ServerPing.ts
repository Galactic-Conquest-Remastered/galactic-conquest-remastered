// Pings a remote Galactic Conquest campaign's info route so the resume list can show live status.
import { InfoSchema, type Info as GcInfo } from "../net/wire/http.js";

export type PingResult = { online: true; info: GcInfo } | { online: false };

/** True when the origin is not this PC; the resume list shows only remote joined matches. */
export function isRemoteOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase();
    return !(host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]");
  } catch {
    return false;
  }
}

/** `GET /v1/campaigns/:id/info` with a timeout. Network errors, timeouts, and bad bodies all count as offline. */
export async function pingServer(
  origin: string,
  matchID: string,
  timeoutMs = 4000,
  fetchImpl: typeof fetch = fetch,
): Promise<PingResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${origin.replace(/\/+$/, "")}/v1/campaigns/${encodeURIComponent(matchID)}/info`;
    const res = await fetchImpl(url, { signal: controller.signal });
    if (!res.ok) return { online: false };
    const parsed = InfoSchema.safeParse(await res.json());
    return parsed.success ? { online: true, info: parsed.data } : { online: false };
  } catch {
    return { online: false };
  } finally {
    clearTimeout(timer);
  }
}
