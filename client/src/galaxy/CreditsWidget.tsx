// Team credits widget with its ledger: each treasury change enters as a line and ticks the counter; battle losses
// enter as lines of their own.
import { useEffect, useRef, useState } from "react";
import { formatCredits } from "@shared/gameplay/creditDisplay.js";
import { CreditIcon } from "../ui/icons.js";
import { CreditLedger, type LedgerRow } from "./hud/CreditLedger.js";
import { usePresence } from "./hud/usePresence.js";
import type { LedgerChangeView } from "./model/types.js";

/** Counter tween per change. */
const TICK_MS = 420;
/** Lines stay mounted this long after the ledger clears, for their fade-out. */
const LINE_EXIT_MS = 300;

type Props = {
  /** Live treasury, including changes the ledger has not shown yet. */
  credits: number;
  changes: readonly LedgerChangeView[];
  /** True once the finished turn has played out on the map, so its income may show. */
  turnDone: boolean;
  label: string;
};

/** The credits cell and the ledger lines under it. */
export function CreditsWidget({ credits, changes, turnDone, label }: Props) {
  const { rows, target } = useLedger(credits, changes, turnDone);
  const shown = useTicker(target);
  const lines = usePresence(rows, (row) => String(row.seq), LINE_EXIT_MS);
  return (
    <>
      <div className="gx-w gx-w--cred gx-hit">
        <div className="gx-cell">
          <small>{label}</small>
          <b>
            <CreditIcon size={18} />
            {formatCredits(shown)}
          </b>
        </div>
      </div>
      {lines.length > 0 ? (
        <ol className="gx-ledger" aria-live="polite">
          {lines.map(({ key, item, leaving }) => (
            <li key={key} className={`gx-ledger-row gx-ledger-row--${item.kind}${leaving ? " is-leaving" : ""}`}>
              <span className="gx-ledger-label">{item.label}</span>
              <span className="gx-ledger-amount">{amountText(item)}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </>
  );
}

/** A line's figure: signed credits, or the spawns a battle took. */
function amountText(change: LedgerChangeView): string {
  if (change.kind === "lost") return `−${change.count}`;
  return `${change.amount >= 0 ? "+" : "−"}${formatCredits(Math.abs(change.amount))}`;
}

/** Feeds changes to one ledger and wakes it on its own schedule; returns the lines and the value the counter heads for. */
function useLedger(credits: number, changes: readonly LedgerChangeView[], turnDone: boolean) {
  const ledgerRef = useRef<CreditLedger | null>(null);
  ledgerRef.current ??= new CreditLedger(changes);
  const ledger = ledgerRef.current;
  const [, bump] = useState(0);
  // Idempotent for one moment in time, so a repeated render shows the same lines.
  ledger.ingest(changes, turnDone);
  ledger.advance(Date.now());

  useEffect(() => {
    const wake = ledger.nextWakeAt();
    if (wake === null) return;
    const id = window.setTimeout(() => bump((n) => n + 1), Math.max(16, wake - Date.now()));
    return () => window.clearTimeout(id);
  });

  return { rows: [...ledger.visible()] as LedgerRow[], target: credits - ledger.uncounted() };
}

/** Eases the shown number to `target` over one tick, starting from wherever it is now. */
function useTicker(target: number): number {
  const [shown, setShown] = useState(target);
  const shownRef = useRef(target);
  useEffect(() => {
    const from = shownRef.current;
    if (from === target) return;
    const start = performance.now();
    let raf = 0;
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / TICK_MS);
      const eased = 1 - (1 - t) ** 3;
      const value = t >= 1 ? target : Math.round(from + (target - from) * eased);
      shownRef.current = value;
      setShown(value);
      if (t < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target]);
  return shown;
}
