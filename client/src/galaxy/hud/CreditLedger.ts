// Paces treasury changes onto the credits widget: spends at once, turn income only after the turn animation ends.
import type { CreditChangeView } from "../model/types.js";

/** Gap between two ledger lines entering, so each one ticks the counter on its own. */
export const LEDGER_STEP_MS = 420;
/** How long the lines stay after the last one entered. */
export const LEDGER_HOLD_MS = 3200;

/** A line on screen and when it entered. */
export type LedgerRow = CreditChangeView & { shownAt: number };

/** Holds back turn income until the turn has played out, then releases every change one line at a time. */
export class CreditLedger {
  private lastSeq: number;
  /** Income received while the turn still plays out. */
  private pending: CreditChangeView[] = [];
  /** Released changes waiting for their line slot. */
  private queued: CreditChangeView[] = [];
  private rows: LedgerRow[] = [];
  private nextSlotAt = 0;
  private lastShownAt = 0;

  /** Starts after `seen`: changes already in the log when the map opened never replay. */
  constructor(seen: readonly CreditChangeView[]) {
    this.lastSeq = seen.reduce((max, change) => Math.max(max, change.seq), 0);
  }

  /** Takes changes newer than the last seen; spends queue now, income waits until `turnDone`. */
  ingest(changes: readonly CreditChangeView[], turnDone: boolean): void {
    for (const change of changes) {
      if (change.seq <= this.lastSeq) continue;
      this.lastSeq = change.seq;
      (change.kind === "spend" ? this.queued : this.pending).push(change);
    }
    if (turnDone && this.pending.length > 0) {
      this.queued.push(...this.pending);
      this.pending = [];
    }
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
    const sum = (changes: readonly CreditChangeView[]) => changes.reduce((total, change) => total + change.amount, 0);
    return sum(this.pending) + sum(this.queued);
  }

  /** When `advance` next has work, or null when nothing waits. */
  nextWakeAt(): number | null {
    if (this.queued.length > 0) return this.nextSlotAt;
    if (this.rows.length > 0) return this.lastShownAt + LEDGER_HOLD_MS;
    return null;
  }
}
