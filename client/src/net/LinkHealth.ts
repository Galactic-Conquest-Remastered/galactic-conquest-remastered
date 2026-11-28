// This seat's own link quality from socket state, ping round trips, and pong age (the server's thresholds).
import type { HealthStatus } from "./wire/view.js";

/** Round trip at which the player sees a degraded-connection warning (`PING_DEGRADED_MS`). */
const PING_DEGRADED_MS = 180;
/** Pong age after which an open link counts as degraded (`HEARTBEAT_DEGRADED_MS`). */
const SILENCE_DEGRADED_MS = 4_500;
/** Pong age after which an open link counts as losing (`HEARTBEAT_LOSING_MS`). */
const SILENCE_LOSING_MS = 6_500;

/** What the HUD shows about this seat's own connection. */
export type LocalConnectionHealth = {
  status: HealthStatus;
  rttMs: number | null;
  /** Local time of the last pong, or null before the first. */
  lastOkAt: number | null;
};

/** Tracks pongs and classifies the local link like the server classifies seats. */
export class LinkHealth {
  private open = false;
  private rttMs: number | null = null;
  private lastOkAt: number | null = null;

  /** The socket opened (true) or dropped (false). */
  noteSocket(open: boolean, now: number): void {
    this.open = open;
    if (open) this.lastOkAt = now;
  }

  /** A pong arrived after `rttMs`. */
  notePong(rttMs: number, now: number): void {
    this.rttMs = Math.max(0, Math.round(rttMs));
    this.lastOkAt = now;
  }

  /** Last measured round trip, sent up with each ping. */
  get lastRtt(): number | null {
    return this.rttMs;
  }

  /** The link's state at `now`. */
  read(now: number): LocalConnectionHealth {
    return { status: this.status(now), rttMs: this.rttMs, lastOkAt: this.lastOkAt };
  }

  /** Socket down is disconnected; then silence, then round trip decide. */
  private status(now: number): HealthStatus {
    if (!this.open) return "disconnected";
    const silence = this.lastOkAt === null ? 0 : now - this.lastOkAt;
    if (silence >= SILENCE_LOSING_MS) return "losing";
    if (silence >= SILENCE_DEGRADED_MS) return "degraded";
    return this.rttMs !== null && this.rttMs >= PING_DEGRADED_MS ? "degraded" : "good";
  }
}
