// Paces ledger lines onto the credits widget: spends at once, income and losses once the map has played their move or battle.
import type { LedgerChangeView } from "../model/types.js";

/** Gap between two ledger lines entering, so each one ticks the counter on its own. */
export const LEDGER_STEP_MS = 420;
/** How long the lines stay after the last one entered. */
export const LEDGER_HOLD_MS = 3200;

/** A line on screen and when it entered. */
export type LedgerRow = LedgerChangeView & { shownAt: number };

/** Holds back income and losses until their action has played out, then releases every change one line at a time. */
export class CreditLedger {
  private lastSeq: number;
  /** Income and losses whose move or battle still plays out. */
  private pending: LedgerChangeView[] = [];
  /** Released changes waiting for their line slot. */
  private queued: LedgerChangeView[] = [];
  private rows: LedgerRow[] = [];
  private nextSlotAt = 0;
  private lastShownAt = 0;

  /** Starts after `seen`: changes already in the log when the map opened never replay. */
  constructor(seen: readonly LedgerChangeView[]) {
    this.lastSeq = seen.reduce((max, change) => Math.max(max, change.seq), 0);
  }

  /** Takes changes newer than the last seen; spends queue now, income and losses wait for `release`. */
  ingest(changes: readonly LedgerChangeView[]): void {
    for (const change of changes) {
      if (change.seq <= this.lastSeq) continue;
      this.lastSeq = change.seq;
      (change.kind === "spend" ? this.queued : this.pending).push(change);
    }
    this.lossesLast();
  }

  /** Queues the waiting lines whose action has played out, `settled` saying so for a line's planet. */
  release(settled: (planetId: string | undefined) => boolean): void {
    const ready = this.pending.filter((change) => settled(change.planetId));
    if (ready.length === 0) return;
    this.pending = this.pending.filter((change) => !ready.includes(change));
    this.queued.push(...ready);
    this.lossesLast();
  }

  /** Brings queued lines on screen one per step and clears the lines once their hold ran out. */
  advance(now: number): void {
    while (this.queued.length > 0 && now >= this.nextSlotAt) {
      const change = this.queued.shift()!;
      this.rows.push({ ...change, shownAt: now });
      this.lastShownAt = now;
      this.nextSlotAt = now + LEDGER_STEP_MS;
    }
    if (this.rows.length > 0 && this.queued.length === 0 && now - this.lastShownAt >= LEDGER_HOLD_MS) this.rows = [];
  }

  /** Lines on screen, oldest first. */
  visible(): readonly LedgerRow[] {
    return this.rows;
  }

  /** Signed credits already in the treasury that the counter has not counted yet. */
  uncounted(): number {
    const sum = (changes: readonly LedgerChangeView[]) =>
      changes.reduce((total, change) => total + (change.kind === "lost" ? 0 : change.amount), 0);
    return sum(this.pending) + sum(this.queued);
  }

  /** Losses queue behind every credit line. */
  private lossesLast(): void {
    this.queued.sort((a, b) => Number(a.kind === "lost") - Number(b.kind === "lost"));
  }

  /** True while a line still waits for its action to play out. */
  waiting(): boolean {
    return this.pending.length > 0;
  }

  /** When `advance` next has work, or null when nothing is queued or on screen. */
  nextWakeAt(): number | null {
    if (this.queued.length > 0) return this.nextSlotAt;
    if (this.rows.length > 0) return this.lastShownAt + LEDGER_HOLD_MS;
    return null;
  }
}
