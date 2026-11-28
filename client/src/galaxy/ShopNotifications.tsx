// Left-edge stacked shop vote and commander purchase notifications (max 3, 5s idle TTL).
import { useEffect, useMemo, useRef, useState } from "react";
import { Credits } from "../ui/icons";
import type { ShopBuyEventView, ShopViewState } from "./model/types.js";
import { usePresence } from "./hud/usePresence.js";
import "./ShopNotifications.css";

const NOTICE_TTL_MS = 5000;
const MAX_NOTICES = 3;

export type ShopNoticeItem =
  | {
      key: string;
      kind: "vote";
      itemId: string;
      itemName: string;
      tierLabel?: string;
      count: number;
      createdAt: number;
      updatedAt: number;
    }
  | {
      key: string;
      kind: "buy";
      seq: number;
      itemId: string;
      itemName: string;
      tierLabel?: string;
      qty?: number;
      price: number;
      createdAt: number;
      updatedAt: number;
    };

type ShopItemMeta = {
  itemId: string;
  itemName: string;
  tierLabel?: string;
  votes: number;
};

/** Formats upgrade tier labels without double-prefixing or calling rarities "Tier". */
function formatTierLabel(
  itemId: string,
  labelPrefix: string | undefined,
  tierLabel: string | undefined,
): string | undefined {
  if (!tierLabel) return undefined;
  if (labelPrefix) return `${labelPrefix}${tierLabel}`;
  return itemId === "star-level" ? tierLabel : `Tier ${tierLabel}`;
}

/** Flattens shop cards and upgrades into a lookup keyed by item id. */
function collectShopMeta(shop: ShopViewState | null): Map<string, ShopItemMeta & { labelPrefix?: string }> {
  const map = new Map<string, ShopItemMeta & { labelPrefix?: string }>();
  if (!shop) return map;
  for (const list of Object.values(shop.cardsByCategory)) {
    for (const card of list) {
      map.set(card.id, { itemId: card.id, itemName: card.name, votes: card.votes });
    }
  }
  for (const list of Object.values(shop.upgradesByCategory)) {
    if (!list) continue;
    for (const up of list) {
      const next = up.tiers[up.ownedIndex + 1];
      map.set(up.id, {
        itemId: up.id,
        itemName: up.name,
        labelPrefix: up.labelPrefix,
        tierLabel: formatTierLabel(up.id, up.labelPrefix, next?.label),
        votes: up.votes,
      });
    }
  }
  return map;
}

/** Pure state reducer for left-edge shop notifications across vote and buy snapshots. */
export function reconcileShopNotices(input: {
  current: ShopNoticeItem[];
  prevVotes: Record<string, number>;
  nextVotes: Record<string, number>;
  meta: Map<string, ShopItemMeta & { labelPrefix?: string }>;
  newEvents: readonly ShopBuyEventView[];
  isCommander: boolean;
  now: number;
}): ShopNoticeItem[] {
  const { prevVotes, nextVotes, meta, newEvents, isCommander, now } = input;
  let items = input.current.filter((n) => now - n.updatedAt < NOTICE_TTL_MS);

  // Remove vote notifications for one-time / tier purchases that can no longer be bought this round.
  const exhaustedIds = new Set(
    newEvents.filter((e) => e.exhaustedForRound).map((e) => e.itemId),
  );
  if (exhaustedIds.size > 0) {
    items = items.filter((n) => !(n.kind === "vote" && exhaustedIds.has(n.itemId)));
  }

  // Update existing vote cards in place or drop them if votes dropped to zero.
  items = items
    .map((n): ShopNoticeItem | null => {
      if (n.kind !== "vote") return n;
      const count = nextVotes[n.itemId] ?? 0;
      if (count <= 0) return null;
      const prev = prevVotes[n.itemId] ?? 0;
      const info = meta.get(n.itemId);
      const changed = count !== prev;
      return {
        ...n,
        itemName: info?.itemName ?? n.itemName,
        tierLabel: info?.tierLabel ?? n.tierLabel,
        count,
        updatedAt: changed ? now : n.updatedAt,
      };
    })
    .filter((n): n is ShopNoticeItem => n !== null);

  // Spawn vote cards for items whose vote count increased while not already visible.
  const visibleVoteIds = new Set(
    items.filter((n) => n.kind === "vote").map((n) => n.itemId),
  );
  for (const [itemId, count] of Object.entries(nextVotes)) {
    const prev = prevVotes[itemId] ?? 0;
    if (count > prev && count > 0 && !visibleVoteIds.has(itemId) && !exhaustedIds.has(itemId)) {
      const info = meta.get(itemId);
      items.push({
        key: `vote:${itemId}`,
        kind: "vote",
        itemId,
        itemName: info?.itemName ?? itemId,
        tierLabel: info?.tierLabel,
        count,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  // Push commander buy notifications for non-commanders only.
  if (!isCommander) {
    for (const ev of newEvents) {
      const info = meta.get(ev.itemId);
      items.push({
        key: `buy:${ev.seq}`,
        kind: "buy",
        seq: ev.seq,
        itemId: ev.itemId,
        itemName: ev.itemName,
        tierLabel: formatTierLabel(ev.itemId, info?.labelPrefix, ev.tierLabel),
        qty: ev.qty,
        price: ev.price,
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  // Keep the MAX_NOTICES most recently updated notifications so live-updated items stay visible.
  if (items.length > MAX_NOTICES) {
    const keepKeys = new Set(
      items
        .map((n, index) => ({ key: n.key, updatedAt: n.updatedAt, index }))
        .sort((a, b) => b.updatedAt - a.updatedAt || b.index - a.index)
        .slice(0, MAX_NOTICES)
        .map((row) => row.key),
    );
    items = items.filter((n) => keepKeys.has(n.key));
  }
  return items;
}

// A notice's stable key.
function noticeKey(notice: ShopNoticeItem): string {
  return notice.key;
}

type ShopNotificationsProps = {
  turn: number;
  phase: string;
  isCommander: boolean;
  shop: ShopViewState | null;
};

/** Renders stacked left-hand shop vote and commander buy notifications. */
export function ShopNotifications({
  turn,
  phase,
  isCommander,
  shop,
}: ShopNotificationsProps) {
  const [notices, setNotices] = useState<ShopNoticeItem[]>([]);
  const prevTurnRef = useRef<number | null>(null);
  const prevVotesRef = useRef<Record<string, number>>({});
  const lastSeqRef = useRef<number>(0);

  const meta = useMemo(() => collectShopMeta(shop), [shop]);

  useEffect(() => {
    if (phase !== "planning" || !shop) {
      setNotices([]);
      prevTurnRef.current = null;
      prevVotesRef.current = {};
      lastSeqRef.current = 0;
      return;
    }

    const nextVotes: Record<string, number> = {};
    for (const [id, row] of meta.entries()) {
      if (row.votes > 0) nextVotes[id] = row.votes;
    }

    if (prevTurnRef.current !== turn) {
      prevTurnRef.current = turn;
      prevVotesRef.current = nextVotes;
      lastSeqRef.current = shop.events[shop.events.length - 1]?.seq ?? 0;
      setNotices([]);
      return;
    }

    const newEvents = shop.events.filter((e) => e.seq > lastSeqRef.current);
    if (newEvents.length > 0) {
      lastSeqRef.current = newEvents[newEvents.length - 1]!.seq;
    }

    const prevVotes = prevVotesRef.current;
    prevVotesRef.current = nextVotes;

    const votesChanged =
      Object.keys(nextVotes).some((k) => nextVotes[k] !== prevVotes[k]) ||
      Object.keys(prevVotes).some((k) => nextVotes[k] !== prevVotes[k]);
    if (!votesChanged && newEvents.length === 0) return;

    const now = Date.now();
    setNotices((current) =>
      reconcileShopNotices({
        current,
        prevVotes,
        nextVotes,
        meta,
        newEvents,
        isCommander,
        now,
      }),
    );
  }, [isCommander, meta, phase, shop, turn]);

  // Prune expired notifications on their exact next 5s idle TTL deadline.
  useEffect(() => {
    if (notices.length === 0) return;
    const now = Date.now();
    const nextExpiry = Math.min(...notices.map((n) => n.updatedAt + NOTICE_TTL_MS));
    const waitMs = Math.max(20, nextExpiry - now);
    const id = window.setTimeout(() => {
      const t = Date.now();
      setNotices((current) => current.filter((n) => t - n.updatedAt < NOTICE_TTL_MS));
    }, waitMs);
    return () => window.clearTimeout(id);
  }, [notices]);

  const shown = usePresence(notices, noticeKey);
  if (shown.length === 0) return null;

  return (
    <>
      {shown.map(({ item: notice, leaving }) => (
        <aside
          key={notice.key}
          className={`gx-sn gx-hit${notice.kind === "buy" ? " gx-sn--buy" : ""}${leaving ? " is-leaving" : ""}`}
          aria-label={notice.kind === "buy" ? "Commander purchase" : "Shop vote"}
          role="status"
        >
          <button
            type="button"
            className="gx-ecn-x"
            aria-label="Dismiss"
            onClick={() =>
              setNotices((current) => current.filter((row) => row.key !== notice.key))
            }
          >
            ×
          </button>
          <div className="gx-sn-kicker">
            <span className="gx-sn-pip" aria-hidden="true" />
            {notice.kind === "buy" ? "Commander purchased" : "Shop vote"}
          </div>
          <div className="gx-sn-title">
            {notice.itemName}
            {notice.tierLabel ? <small>{notice.tierLabel}</small> : null}
            {notice.kind === "buy" && notice.qty && notice.qty > 1 ? (
              <small>×{notice.qty}</small>
            ) : null}
          </div>
          {notice.kind === "vote" ? (
            <div className="gx-sn-meta">
              <b>{notice.count}</b>
              <span>{notice.count === 1 ? "vote" : "votes"}</span>
            </div>
          ) : (
            <div className="gx-sn-meta gx-sn-meta--buy">
              <Credits amount={notice.price} size={14} />
            </div>
          )}
        </aside>
      ))}
    </>
  );
}
