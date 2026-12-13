// Full-stage shop screen: category tabs, horizontal plates, center-zoom Buy/Vote modal.
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { isTextField } from "../ui/inputGuards.js";
import { CommandErrorText } from "../net/CommandErrorText.js";
import { useCommands } from "../net/hooks/useCommands.js";
import type { CommandTask } from "../net/PendingCommands.js";
import { useConquestStatus } from "../net/hooks/useConquestStatus.js";
import { BfButton } from "../ui/BfDialog";
import { CardHover } from "../ui/CardHover";
import { Credits } from "../ui/icons";
import { playClickSound, playHoverSound } from "../ui/sounds";
import { ShopAffordability, type ShopActionCheck } from "./hud/ShopAffordability.js";
import { ShopArtLookup } from "./hud/ShopArtLookup.js";
import type { GalaxyViewState } from "./model/types.js";
import { ScreenBackdrop } from "./ScreenBackdrop";
import {
  nextTier,
  type ShopCard,
  type ShopCategory,
  type ShopViewState,
  type TieredUpgrade,
} from "./shopData";
import "./ShopPanel.css";
import { ShopVoteBadge } from "./ShopParts";
import { ShopRowScroll } from "./ShopRowScroll.js";
import { StarCardUnlockInfo } from "./starCards/StarCardUnlockInfo.js";
import { UpgradeExplainer } from "./UpgradeExplainer";
import "../ui/menuMotion.css";

// Index of the next (or current, if maxed) star-unlocks rung.
function previewTierIndex(upgrade: TieredUpgrade): number {
  return nextTier(upgrade) ? upgrade.ownedIndex + 1 : upgrade.ownedIndex;
}

// Owned Common/Uncommon/Rare/Epic index for rarity pips on the info screen.
function ownedStarLevel(shop: ShopViewState): number {
  for (const list of Object.values(shop.upgradesByCategory)) {
    const row = list?.find((upgrade) => upgrade.id === "star-level");
    if (row) return row.ownedIndex;
  }
  return 0;
}

export type ShopAction = { itemId: string; kind: "buy" | "vote" | "revoke" };

type ModalOrigin = {
  id: string;
  fromX: number;
  fromY: number;
  closing: boolean;
};

type ShopPanelProps = {
  shop: ShopViewState;
  galaxy: Pick<GalaxyViewState, "phase" | "isCommander" | "treasury"> & {
    singleplayer?: boolean;
  };
  /** Optional: Escape on the card grid leaves the shop. No Back button is rendered. */
  onBack?: () => void;
  /** Slides the card row right of the HUD's left notice stack while notices are up. */
  noticeColumn?: boolean;
  /** Optional lifted pending state so in-flight commands survive switching away from the Shop tab. */
  pendingAction?: ShopAction | null;
  onPendingActionChange?: (
    next: ShopAction | null | ((current: ShopAction | null) => ShopAction | null),
  ) => void;
};

/** Full-stage shop overlay with center-zoom card modal for Commander Buy or Player Vote. */
export function ShopPanel({
  shop,
  galaxy,
  onBack,
  noticeColumn,
  pendingAction: controlledPending,
  onPendingActionChange,
}: ShopPanelProps) {
  const commands = useCommands();
  const { localPlayer } = useConquestStatus();
  const firstCategory = shop.categories[0]?.id ?? "reinforcements";
  const [category, setCategory] = useState<ShopCategory>(firstCategory);
  const [selectedId, setSelectedId] = useState("");
  const [modal, setModal] = useState<ModalOrigin | null>(null);
  const [localPending, setLocalPending] = useState<ShopAction | null>(null);
  const pendingAction = controlledPending !== undefined ? controlledPending : localPending;
  const setPendingAction = onPendingActionChange ?? setLocalPending;
  const [moveError, setMoveError] = useState<string | null>(null);
  const [errorLeaving, setErrorLeaving] = useState(false);
  const [cardNotice, setCardNotice] = useState<CardNotice | null>(null);
  const [infoOpen, setInfoOpen] = useState(false);
  const [peek, setPeek] = useState({ start: false, end: false });
  const stageRef = useRef<HTMLElement>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const rowRef = useRef<HTMLDivElement>(null);

  const modalOpen = modal !== null && !modal.closing;
  const upgrades = shop.upgradesByCategory[category];
  const cards = shop.cardsByCategory[category] ?? [];
  const hasItems = upgrades ? upgrades.length > 0 : cards.length > 0;
  const modalCard = modal ? cards.find((c) => c.id === modal.id) : undefined;
  const modalUpgrade = modal ? upgrades?.find((u) => u.id === modal.id) : undefined;
  const infoUpgrade = upgrades?.find((u) => u.id === selectedId);
  const fullInfo = infoOpen && infoUpgrade?.id === "star-unlocks";

  // Plays modal exit transition before unmounting focused card.
  function closeModal() {
    setModal((m) => (m && !m.closing ? { ...m, closing: true } : m));
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setModal(null), 200);
  }
  useEffect(() => () => window.clearTimeout(closeTimer.current), []);

  // Turns the vertical wheel into a smooth horizontal glide of the card row.
  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    function onWheel(event: WheelEvent) {
      const el = rowRef.current;
      if (!el || el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      ShopRowScroll.instance.wheel(el, event);
    }
    row.addEventListener("wheel", onWheel, { passive: false });
    return () => row.removeEventListener("wheel", onWheel);
  }, [category, hasItems]);

  // Pins left/right overflow fades to the clipped edges.
  useEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    function sync() {
      const el = rowRef.current;
      if (!el) return;
      setPeek(ShopRowScroll.instance.peek(el));
    }
    sync();
    const later = requestAnimationFrame(sync);
    row.addEventListener("scroll", sync, { passive: true });
    const ro = new ResizeObserver(sync);
    ro.observe(row);
    if (row.firstElementChild instanceof HTMLElement) ro.observe(row.firstElementChild);
    return () => {
      cancelAnimationFrame(later);
      row.removeEventListener("scroll", sync);
      ro.disconnect();
    };
  }, [category, hasItems]);

  // Arrow keys glide one card while the center modal is closed.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (infoOpen || modal !== null || isTextField(event.target)) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      const el = rowRef.current;
      if (!el || el.scrollWidth <= el.clientWidth) return;
      event.preventDefault();
      ShopRowScroll.instance.page(el, event.key === "ArrowRight" ? 1 : -1);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [category, infoOpen, modal]);

  // Escape closes info, then the center modal, or leaves the shop from the card grid.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || isTextField(event.target)) return;
      if (infoOpen) return;
      if (modal !== null) {
        event.stopPropagation();
        closeModal();
        return;
      }
      onBack?.();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [infoOpen, modal, onBack]);

  // Plays the clicked card's notice for a few seconds, then fades it out; a newer click restarts it.
  useEffect(() => {
    if (!cardNotice || cardNotice.leaving) return;
    const seq = cardNotice.seq;
    const leave = window.setTimeout(() => {
      setCardNotice((n) => (n && n.seq === seq ? { ...n, leaving: true } : n));
    }, CARD_NOTICE_HOLD_MS);
    const clear = window.setTimeout(() => {
      setCardNotice((n) => (n && n.seq === seq ? null : n));
    }, CARD_NOTICE_HOLD_MS + NOTICE_FADE_MS);
    return () => {
      window.clearTimeout(leave);
      window.clearTimeout(clear);
    };
  }, [cardNotice?.seq]);

  // Fades the general shop error out after a few seconds instead of leaving it up.
  useEffect(() => {
    setErrorLeaving(false);
    if (!moveError) return;
    const leave = window.setTimeout(() => setErrorLeaving(true), SHOP_ERROR_HOLD_MS);
    const clear = window.setTimeout(() => setMoveError(null), SHOP_ERROR_HOLD_MS + NOTICE_FADE_MS);
    return () => {
      window.clearTimeout(leave);
      window.clearTimeout(clear);
    };
  }, [moveError]);

  // Why opening an item is blocked, or null when allowed.
  function openBlockedReason(row: ShopCard | TieredUpgrade): string | null {
    if (galaxy.phase !== "planning") return "Shop actions are only available during planning.";
    if (!localPlayer || localPlayer.role !== "player" || !localPlayer.side) {
      return "Observers cannot act in the shop.";
    }
    if (row.lockPlanet) return `Conquer ${row.lockPlanet} to unlock this.`;
    if ("unlimited" in row && row.unlimited) return "This unit is already unlocked.";
    if ("tiers" in row && nextTier(row) == null) return "This upgrade is maxed.";
    return null;
  }

  // Opens the center-zoom modal animated from the clicked card's screen center.
  function openCardModal(el: HTMLElement, row: ShopCard | TieredUpgrade) {
    const reason = openBlockedReason(row);
    if (reason) {
      setMoveError(null);
      setCardNotice((prev) => ({ id: row.id, text: reason, seq: (prev?.seq ?? 0) + 1, leaving: false }));
      return;
    }
    setMoveError(null);
    setCardNotice(null);
    setSelectedId(row.id);

    const stage = stageRef.current;
    let fromX = 0;
    let fromY = 0;
    if (stage) {
      const sr = stage.getBoundingClientRect();
      const cr = el.getBoundingClientRect();
      const scaleX = sr.width > 0 ? 1920 / sr.width : 1;
      const scaleY = sr.height > 0 ? 1080 / sr.height : 1;
      const cardCx = (cr.left + cr.width / 2 - sr.left) * scaleX;
      const cardCy = (cr.top + cr.height / 2 - sr.top) * scaleY;
      fromX = cardCx - 960;
      fromY = cardCy - 510;
    }
    window.clearTimeout(closeTimer.current);
    setModal({ id: row.id, fromX, fromY, closing: false });
  }

  // Reveals a clipped peek card; fully visible cards zoom to center.
  function onCardActivate(el: HTMLElement, row: ShopCard | TieredUpgrade) {
    const scroller = rowRef.current;
    if (scroller && !ShopRowScroll.instance.isFullyVisible(scroller, el)) {
      ShopRowScroll.instance.reveal(scroller, el);
      return;
    }
    openCardModal(el, row);
  }

  // Price to buy the unit or next upgrade tier.
  function itemPrice(row: ShopCard | TieredUpgrade): number {
    if ("tiers" in row) return nextTier(row)?.price ?? 0;
    return row.cost;
  }

  // True when an unlock-forever unit or tiered upgrade has reached completion.
  function isItemFinished(row: ShopCard | TieredUpgrade): boolean {
    if ("tiers" in row) return nextTier(row) == null;
    return Boolean(row.unlimited);
  }

  // Shows the pending mark until the server acks or rejects; a rejection shows its reason.
  function settle(action: ShopAction, task: CommandTask) {
    setPendingAction(action);
    void task.then((result) => {
      setPendingAction((current) => (current === action ? null : current));
      if (result.isErr) setMoveError(CommandErrorText.instance.of(result.error));
    });
  }

  // Dispatches immediate commander buy from team treasury and closes modal.
  function confirmBuy(row: ShopCard | TieredUpgrade) {
    const price = itemPrice(row);
    const check = ShopAffordability.instance.canBuy({
      phase: galaxy.phase,
      localPlayer,
      isCommander: galaxy.isCommander,
      teamCredits: galaxy.treasury.credits,
      price,
      lockPlanet: row.lockPlanet,
      finished: isItemFinished(row),
    });
    if (!check.ok) {
      setMoveError(check.reason);
      return;
    }
    setMoveError(null);
    settle({ itemId: row.id, kind: "buy" }, commands.buyItem(row.id));
    closeModal();
  }

  // Dispatches non-commander single shop vote and closes modal.
  function confirmVote(row: ShopCard | TieredUpgrade) {
    const check = ShopAffordability.instance.canVote({
      phase: galaxy.phase,
      localPlayer,
      isCommander: galaxy.isCommander,
      lockPlanet: row.lockPlanet,
      finished: isItemFinished(row),
    });
    if (!check.ok) {
      setMoveError(check.reason);
      return;
    }
    setMoveError(null);
    settle({ itemId: row.id, kind: "vote" }, commands.shopVote(row.id));
    closeModal();
  }

  // Revoke needs only a teammate seat in planning; lock and finished states do not apply.
  function canRevoke(): ShopActionCheck {
    return ShopAffordability.instance.canVote({ phase: galaxy.phase, localPlayer, isCommander: galaxy.isCommander });
  }

  // Takes back this player's shop vote and closes modal; the notice count drops in place.
  function confirmRevoke(row: ShopCard | TieredUpgrade) {
    const check = canRevoke();
    if (!check.ok) {
      setMoveError(check.reason);
      return;
    }
    setMoveError(null);
    settle({ itemId: row.id, kind: "revoke" }, commands.clearShopVote());
    closeModal();
  }

  if (fullInfo && infoUpgrade) {
    return (
      <StarCardUnlockInfo
        tierRanks={infoUpgrade.tiers.map((tier) => tier.unlockRank ?? Number(tier.label))}
        tier={previewTierIndex(infoUpgrade)}
        starLevel={ownedStarLevel(shop)}
        onBack={() => setInfoOpen(false)}
      />
    );
  }

  const activeModalRow = modalCard ?? modalUpgrade;
  const activePrice = activeModalRow ? itemPrice(activeModalRow) : 0;
  const activeFinished = activeModalRow ? isItemFinished(activeModalRow) : true;
  const buyCheck = activeModalRow
    ? ShopAffordability.instance.canBuy({
        phase: galaxy.phase,
        localPlayer,
        isCommander: galaxy.isCommander,
        teamCredits: galaxy.treasury.credits,
        price: activePrice,
        lockPlanet: activeModalRow.lockPlanet,
        finished: activeFinished,
      })
    : { ok: false as const, reason: "" };
  const voteCheck = activeModalRow
    ? ShopAffordability.instance.canVote({
        phase: galaxy.phase,
        localPlayer,
        isCommander: galaxy.isCommander,
        lockPlanet: activeModalRow.lockPlanet,
        finished: activeFinished,
      })
    : { ok: false as const, reason: "" };
  const revokeCheck = canRevoke();

  return (
    <section
      ref={stageRef}
      className={`gx-shop${modal !== null ? " has-modal" : ""}${noticeColumn ? " has-notice-col" : ""}`}
      aria-label="Shop"
    >
      <ScreenBackdrop />
      {moveError ? (
        <div key={moveError} className={`gx-shop-err${errorLeaving ? " is-leaving" : ""}`} role="alert">
          {noticeText(moveError)}
        </div>
      ) : null}
      <div className={`gx-shop-main${modalOpen ? " is-dim" : ""}`}>
        <div className="gx-shop-cats" role="tablist">
          {shop.categories.map((item, index) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={category === item.id}
              className={`menu-enter-fade${category === item.id ? " is-on" : ""}`}
              style={{ animationDelay: `${120 + index * 40}ms` }}
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("soft");
                setCategory(item.id);
                setSelectedId("");
                setCardNotice(null);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className={`gx-shop-rail${peek.start ? " has-peek-start" : ""}${peek.end ? " has-peek-end" : ""}`}>
          <div key={category} ref={rowRef} className="gx-shop-row">
            <div className="gx-shop-track">
              {!hasItems ? (
                <p className="gx-shop-empty menu-enter-fade">Nothing listed</p>
              ) : upgrades ? (
                upgrades.map((upgrade, index) => (
                  <UpgradeCardView
                    key={upgrade.id}
                    upgrade={upgrade}
                    pending={pendingAction?.itemId === upgrade.id}
                    hidden={modal?.id === upgrade.id}
                    hideVotes={galaxy.singleplayer}
                    enterDelayMs={120 + index * 100}
                    notice={cardNotice?.id === upgrade.id ? cardNotice : null}
                    onSelect={(el) => onCardActivate(el, upgrade)}
                    onInfo={() => {
                      setSelectedId(upgrade.id);
                      setModal(null);
                      setInfoOpen(true);
                    }}
                  />
                ))
              ) : (
                cards.map((card, index) => (
                  <ShopCardView
                    key={card.id}
                    card={card}
                    factionId={shop.factionId}
                    pending={pendingAction?.itemId === card.id}
                    hidden={modal?.id === card.id}
                    hideVotes={galaxy.singleplayer}
                    enterDelayMs={120 + index * 100}
                    notice={cardNotice?.id === card.id ? cardNotice : null}
                    onSelect={(el) => onCardActivate(el, card)}
                  />
                ))
              )}
            </div>
          </div>
        </div>
      </div>

      {modal && activeModalRow ? (
        <div
          className={`gx-shop-modal gx-hit${modal.closing ? " is-closing" : ""}`}
          role="dialog"
          aria-modal="true"
          aria-label={activeModalRow.name}
          onClick={closeModal}
        >
          <div
            className="gx-shop-focus"
            style={
              {
                "--from-x": `${modal.fromX.toFixed(1)}px`,
                "--from-y": `${modal.fromY.toFixed(1)}px`,
              } as CSSProperties
            }
            onClick={(event) => event.stopPropagation()}
          >
            <div className="gx-shop-focus-card">
              {modalCard ? (
                <ShopCardView
                  card={modalCard}
                  factionId={shop.factionId}
                  hideVotes={galaxy.singleplayer}
                  staticPreview
                />
              ) : modalUpgrade ? (
                <UpgradeCardView upgrade={modalUpgrade} hideVotes={galaxy.singleplayer} staticPreview />
              ) : null}
            </div>
            {galaxy.isCommander && !buyCheck.ok ? (
              <div className="gx-shop-focus-warn">{buyCheck.reason}</div>
            ) : null}
            <div className="gx-shop-focus-acts">
              {galaxy.isCommander ? (
                <BfButton
                  kind="hot"
                  disabled={!buyCheck.ok || pendingAction !== null}
                  onClick={() => confirmBuy(activeModalRow)}
                >
                  Buy
                </BfButton>
              ) : activeModalRow.myVote ? (
                <BfButton
                  kind="hot"
                  disabled={!revokeCheck.ok || pendingAction !== null}
                  onClick={() => confirmRevoke(activeModalRow)}
                >
                  Revoke vote
                </BfButton>
              ) : (
                <BfButton
                  kind="hot"
                  disabled={!voteCheck.ok || pendingAction !== null}
                  onClick={() => confirmVote(activeModalRow)}
                >
                  Vote
                </BfButton>
              )}
              <BfButton onClick={closeModal}>Cancel</BfButton>
            </div>
          </div>
        </div>
      ) : null}

      {infoOpen && infoUpgrade ? (
        <UpgradeExplainer
          id={infoUpgrade.id}
          name={infoUpgrade.name}
          onClose={() => setInfoOpen(false)}
        />
      ) : null}
    </section>
  );
}

type ShopCardViewProps = {
  card: ShopCard;
  factionId: string;
  pending?: boolean;
  hidden?: boolean;
  hideVotes?: boolean;
  enterDelayMs?: number;
  notice?: CardNotice | null;
  onSelect?: (el: HTMLElement) => void;
  staticPreview?: boolean;
};

/** One unit portrait card showing votes, owned/unlocked status, and round purchases. */
function ShopCardView({
  card,
  factionId,
  pending,
  hidden,
  hideVotes,
  enterDelayMs = 0,
  notice,
  onSelect,
  staticPreview,
}: ShopCardViewProps) {
  const art = ShopArtLookup.instance.portraitUrl(card.id, factionId);
  const locked = Boolean(card.lockPlanet);
  const unlockMode = Boolean(card.unlockMode || card.unlimited);
  const unlocked = Boolean(card.unlimited);
  const packSize = Math.max(1, card.packSize ?? 1);
  const showPack = !unlockMode;
  const botPack = !unlockMode && card.botOwned !== undefined ? Math.max(1, card.botPackSize ?? 1) : null;
  const botRound = card.botBoughtThisRound ?? 0;
  const boughtRound = card.boughtThisRound > 0 || botRound > 0;
  const comeback = card.comeback ?? 0;

  const classes = [
    "gx-shop-card",
    staticPreview ? "" : "menu-enter-fade",
    pending ? "is-pending" : "",
    locked ? "is-lock" : "",
    unlocked ? "is-unlocked" : "",
    card.myVote ? "is-voted" : "",
    hidden ? "is-modal-hidden" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <button
      type="button"
      className={classes}
      style={staticPreview ? undefined : { animationDelay: `${enterDelayMs}ms` }}
      onMouseEnter={staticPreview || locked || unlocked ? undefined : playHoverSound}
      onClick={
        staticPreview
          ? undefined
          : (event) => {
              playClickSound("hard");
              onSelect?.(event.currentTarget);
            }
      }
      disabled={staticPreview || pending}
    >
      <div className="gx-shop-plate">
        {art ? (
          <img
            className="gx-shop-art"
            src={art}
            alt=""
            referrerPolicy="no-referrer"
          />
        ) : (
          <div className="gx-shop-art gx-shop-art--empty" aria-label="Generic unit" />
        )}
        <div className="gx-shop-fade">
          <div className="gx-shop-aur">{card.name}</div>
          <h3>{card.name}</h3>
          <div className="gx-shop-rule">
            <div className="gx-shop-price">
              <b>{unlocked ? "UNLOCKED" : <Credits amount={card.cost} size={20} />}</b>
              {showPack ? (
                <em
                  className={`gx-shop-pack${packSize > 1 ? " is-scaled" : ""}`}
                  aria-label={
                    botPack !== null
                      ? `${packSize} player and ${botPack} bot spawns per buy`
                      : `${packSize} spawn${packSize === 1 ? "" : "s"} per buy`
                  }
                >
                  ×{packSize}
                  {botPack !== null ? (
                    <>
                      <small>Players</small>
                      <span className="gx-shop-bots">
                        ×{botPack}
                        <small>Bots</small>
                      </span>
                    </>
                  ) : null}
                </em>
              ) : null}
            </div>
            {boughtRound ? (
              <span className="gx-shop-round">
                {unlockMode ? (
                  "Bought this round"
                ) : botPack !== null ? (
                  <>
                    +{card.boughtThisRound}
                    <span className="gx-shop-bots">+{botRound}</span> this round
                  </>
                ) : (
                  `+${card.boughtThisRound} this round`
                )}
              </span>
            ) : unlocked ? (
              <span className="gx-shop-status">Permanent</span>
            ) : unlockMode ? (
              <span className="gx-shop-status">Unlock</span>
            ) : null}
          </div>
        </div>
      </div>
      <CardHover />
      {!hideVotes && !locked && !unlocked ? (
        <ShopVoteBadge votes={card.votes} mine={card.myVote} />
      ) : null}
      {locked ? (
        <span className="gx-shop-lock" aria-label={`Conquer ${card.lockPlanet} to unlock`}>
          <ShopLockMark />
        </span>
      ) : null}
      {notice ? <ShopCardNotice notice={notice} /> : null}
      {unlockMode ? (
        unlocked ? (
          <span className="gx-shop-unlocked" aria-label="Unlocked permanently">
            Unlocked
          </span>
        ) : comeback > 0 ? (
          <span className="gx-shop-chip" aria-label={`${comeback} per battle from the comeback bonus`}>
            <em>+{comeback}</em>
            <small>Comeback</small>
          </span>
        ) : null
      ) : comeback > 0 ? (
        <span
          className="gx-shop-chip gx-shop-chip--split"
          aria-label={`${card.owned} owned, ${comeback} more per battle from the comeback bonus`}
        >
          <span>
            <em>{card.owned}</em>
            <small>Owned</small>
          </span>
          <span>
            <em>+{comeback}</em>
            <small>Comeback</small>
          </span>
        </span>
      ) : card.botOwned !== undefined ? (
        <span className="gx-shop-chip gx-shop-chip--split" aria-label={`${card.owned} for players, ${card.botOwned} for bots`}>
          <span>
            <em>{card.owned}</em>
            <small>Players</small>
          </span>
          <span>
            <em>{card.botOwned}</em>
            <small>Bots</small>
          </span>
        </span>
      ) : (
        <span className="gx-shop-chip" aria-label={`${card.owned} owned`}>
          <em>{card.owned}</em>
          <small>Owned</small>
        </span>
      )}
    </button>
  );
}

type UpgradeCardViewProps = {
  upgrade: TieredUpgrade;
  pending?: boolean;
  hidden?: boolean;
  hideVotes?: boolean;
  enterDelayMs?: number;
  notice?: CardNotice | null;
  onSelect?: (el: HTMLElement) => void;
  onInfo?: () => void;
  staticPreview?: boolean;
};

// Upgrades whose starting rung is a real, shown tier; for the rest rung 0 is just "nothing bought".
const SHOWS_BASE_TIER = new Set(["star-level"]);

/** Tiered upgrade plate with step rail, votes, round-buy indicator, and info button. */
function UpgradeCardView({
  upgrade,
  pending,
  hidden,
  hideVotes,
  enterDelayMs = 0,
  notice,
  onSelect,
  onInfo,
  staticPreview,
}: UpgradeCardViewProps) {
  const prefix = upgrade.labelPrefix ?? "";
  const current = upgrade.tiers[upgrade.ownedIndex];
  const next = nextTier(upgrade);
  const art = ShopArtLookup.instance.portraitUrl(upgrade.id);
  const firstShown = SHOWS_BASE_TIER.has(upgrade.id) ? 0 : 1;
  const locked = Boolean(upgrade.lockPlanet);
  const maxed = next == null;
  const boughtRound = upgrade.boughtThisRound > 0;
  const comebackIndex = upgrade.comebackIndex ?? -1;
  const comebackTier = comebackIndex > upgrade.ownedIndex ? upgrade.tiers[comebackIndex] : undefined;

  return (
    <div
      className={`gx-shop-slot${staticPreview ? "" : " menu-enter-fade"}${hidden ? " is-modal-hidden" : ""}`}
      style={staticPreview ? undefined : { animationDelay: `${enterDelayMs}ms` }}
    >
      <button
        type="button"
        className={`gx-shop-card gx-shop-card--upgrade${pending ? " is-pending" : ""}${locked ? " is-lock" : ""}${maxed ? " is-unlocked" : ""}${upgrade.myVote ? " is-voted" : ""}`}
        onMouseEnter={staticPreview || locked || maxed ? undefined : playHoverSound}
        onClick={
          staticPreview
            ? undefined
            : (event) => {
                playClickSound("hard");
                onSelect?.(event.currentTarget);
              }
        }
        disabled={staticPreview || pending}
      >
        <div className="gx-shop-plate">
          {art ? (
            <img className="gx-shop-art gx-shop-art--upgrade" src={art} alt="" referrerPolicy="no-referrer" draggable={false} />
          ) : (
            <div className="gx-shop-art gx-shop-art--empty" aria-hidden="true" />
          )}
          <div className="gx-shop-fade">
            <div className="gx-shop-aur">{upgrade.name}</div>
            <h3>{upgrade.name}</h3>
            <span className={`gx-tier-rail${SHOWS_BASE_TIER.has(upgrade.id) ? " is-fill" : ""}`}>
              {upgrade.tiers.map((tier, i) => {
                if (i < firstShown) return null;
                const light = (tier.color ?? "").toLowerCase() === "#d2dce2";
                return (
                  <span
                    key={tier.label}
                    className={`gx-tier-step${i <= upgrade.ownedIndex ? " is-owned" : i <= comebackIndex ? " is-comeback" : ""}${
                      SHOWS_BASE_TIER.has(upgrade.id) && light ? " is-light" : ""
                    }`}
                    style={{ "--tier": tier.color ?? "#d2dce2" } as CSSProperties}
                  >
                    {tier.label}
                  </span>
                );
              })}
            </span>
            <div className="gx-shop-rule">
              <b>{next ? <Credits amount={next.price} size={20} /> : "MAXED"}</b>
              {boughtRound ? (
                <span className="gx-shop-round">Bought this round</span>
              ) : comebackTier ? (
                <span className="gx-shop-status">{`Comeback ${prefix}${comebackTier.label}`}</span>
              ) : !next ? (
                <span className="gx-shop-status">
                  {current && current.label !== "0" ? `Current ${prefix}${current.label}` : "Complete"}
                </span>
              ) : null}
            </div>
          </div>
        </div>
        <CardHover />
        {!hideVotes && !locked && !maxed ? (
          <ShopVoteBadge votes={upgrade.votes} mine={upgrade.myVote} />
        ) : null}
        {locked ? (
          <span className="gx-shop-lock" aria-label={`Conquer ${upgrade.lockPlanet} to unlock`}>
            <ShopLockMark />
          </span>
        ) : null}
        {notice ? <ShopCardNotice notice={notice} /> : null}
      </button>
      {onInfo && !staticPreview ? (
        <button
          type="button"
          className="gx-shop-info"
          aria-label={`About ${upgrade.name}`}
          onMouseEnter={playHoverSound}
          onClick={() => {
            playClickSound("soft");
            onInfo();
          }}
        >
          i
        </button>
      ) : null}
    </div>
  );
}

/** Why a card could not be opened, shown on that card; seq restarts the animation on a repeat click. */
type CardNotice = { id: string; text: string; seq: number; leaving: boolean };

const CARD_NOTICE_HOLD_MS = 2400;
const SHOP_ERROR_HOLD_MS = 4000;
const NOTICE_FADE_MS = 220;

// Drops the sentence period; BF2 warnings are bare uppercase lines.
function noticeText(text: string): string {
  return text.replace(/\.\s*$/, "");
}

// BF2 Collection-style warning band across the clicked card, under its padlock.
function ShopCardNotice({ notice }: { notice: CardNotice }) {
  return (
    <span key={notice.seq} className={`gx-card-notice${notice.leaving ? " is-leaving" : ""}`} role="alert">
      <span className="gx-card-notice-text">{noticeText(notice.text)}</span>
    </span>
  );
}

// Collection-style filled padlock for gated shop plates.
function ShopLockMark() {
  return (
    <svg viewBox="0 0 64 80" aria-hidden="true">
      <path
        d="M17 36 V24 a15 15 0 0 1 30 0 V36"
        fill="none"
        stroke="currentColor"
        strokeWidth="6.5"
        strokeLinecap="round"
      />
      <rect x="10" y="34" width="44" height="38" rx="4" fill="currentColor" />
      <rect x="29.5" y="47" width="5" height="14" rx="1" fill="#05070a" />
    </svg>
  );
}
