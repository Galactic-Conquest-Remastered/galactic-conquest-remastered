// Left-edge notices for teammates when the commander orders one of the side's ships, with a Go to camera button.
import { useEffect, useRef, useState } from "react";
import type { FleetShipView } from "../model/types.js";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import { usePresence } from "../hud/usePresence.js";
import "../ElectionCallNotice.css";
import "../ShopNotifications.css";

const NOTICE_TTL_MS = 5000;
const MAX_NOTICES = 3;

/** One commander order shown to a teammate. */
export type OrderNotice = {
  key: string;
  fleetId: string;
  from: string | null;
  to: string;
  updatedAt: number;
};

/** Each living ship's ordered destination, keyed by ship id. */
export function orderTargets(ships: readonly FleetShipView[]): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const ship of ships) {
    if (ship.destroyed || !ship.planetId) continue;
    out[ship.id] = ship.order?.kind === "move" ? ship.order.to : null;
  }
  return out;
}

/** Pure reducer: adds a notice for every new or changed order, drops cleared ones, expires and caps the stack. */
export function reconcileOrderNotices(input: {
  current: OrderNotice[];
  prev: Record<string, string | null>;
  next: Record<string, string | null>;
  originOf: (fleetId: string) => string | null;
  now: number;
}): OrderNotice[] {
  const { prev, next, originOf, now } = input;
  let items = input.current.filter((n) => now - n.updatedAt < NOTICE_TTL_MS && next[n.fleetId]);
  for (const [fleetId, to] of Object.entries(next)) {
    if (!to || prev[fleetId] === to) continue;
    items = items.filter((n) => n.fleetId !== fleetId);
    items.push({ key: `order:${fleetId}:${to}:${now}`, fleetId, from: originOf(fleetId), to, updatedAt: now });
  }
  return items.slice(-MAX_NOTICES);
}

// A notice's stable key.
function noticeKey(notice: OrderNotice): string {
  return notice.key;
}

type CommanderOrderNoticesProps = {
  phase: string;
  /** The commander gave the order, so they get no notice. */
  isCommander: boolean;
  /** The viewer side's ships. */
  ships: readonly FleetShipView[];
  nameOf: (planetId: string) => string;
  onGoTo: (fleetId: string) => void;
};

/** Renders the commander-order notices in the left stack. */
export function CommanderOrderNotices({ phase, isCommander, ships, nameOf, onGoTo }: CommanderOrderNoticesProps) {
  const [notices, setNotices] = useState<OrderNotice[]>([]);
  // Null until the first planning snapshot, so orders already standing on join raise no notice.
  const prevRef = useRef<Record<string, string | null> | null>(null);

  // Diffs each snapshot's orders against the last one.
  useEffect(() => {
    if (phase !== "planning" || isCommander) {
      prevRef.current = null;
      setNotices([]);
      return;
    }
    const next = orderTargets(ships);
    const prev = prevRef.current;
    prevRef.current = next;
    if (!prev) return;
    const changed = Object.keys({ ...prev, ...next }).some((id) => prev[id] !== next[id]);
    if (!changed) return;
    const origin = new Map(ships.map((ship) => [ship.id, ship.planetId]));
    setNotices((current) =>
      reconcileOrderNotices({ current, prev, next, originOf: (id) => origin.get(id) ?? null, now: Date.now() }),
    );
  }, [isCommander, phase, ships]);

  // Prunes each notice on its TTL deadline.
  useEffect(() => {
    if (notices.length === 0) return;
    const nextExpiry = Math.min(...notices.map((n) => n.updatedAt + NOTICE_TTL_MS));
    const id = window.setTimeout(() => {
      const t = Date.now();
      setNotices((current) => current.filter((n) => t - n.updatedAt < NOTICE_TTL_MS));
    }, Math.max(20, nextExpiry - Date.now()));
    return () => window.clearTimeout(id);
  }, [notices]);

  const shown = usePresence(notices, noticeKey);
  if (shown.length === 0) return null;
  return (
    <>
      {shown.map(({ item: notice, leaving }) => (
        <aside
          key={notice.key}
          className={`gx-sn gx-sn--order gx-hit${leaving ? " is-leaving" : ""}`}
          aria-label="Commander order"
          role="status"
        >
          <button
            type="button"
            className="gx-ecn-x"
            aria-label="Dismiss"
            onClick={() => setNotices((current) => current.filter((row) => row.key !== notice.key))}
          >
            ×
          </button>
          <div className="gx-sn-kicker">
            <span className="gx-sn-pip" aria-hidden="true" />
            Commander order
          </div>
          <div className="gx-sn-title">
            {nameOf(notice.to)}
            {notice.from ? <small>From {nameOf(notice.from)}</small> : null}
          </div>
          <button
            type="button"
            className="gx-ecn-btn gx-sn-go"
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              onGoTo(notice.fleetId);
            }}
          >
            Go to
          </button>
        </aside>
      ))}
    </>
  );
}
