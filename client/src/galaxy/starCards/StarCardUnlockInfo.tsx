// Collection-style star card page: which cards each shop tier opens, locked like Battlefront II.
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { gameAsset } from "../../ui/gameAssets";
import { MenuDust } from "../../ui/MenuDust";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import "../../ui/menuMotion.css";
import { cardTier, cardUnlocked, starCardTabs, type PreviewCard, type StarCardKind, type StarCardSection } from "./catalog.js";
import "./StarCardUnlockInfo.css";

const EXIT_MS = 220;

type StarCardUnlockInfoProps = {
  /** Native rank of every star-unlocks rung, in tier order (index 0 is tier 0). */
  tierRanks: number[];
  /** Tier index being previewed. */
  tier: number;
  /** Owned star card level; every card wears that rarity frame. */
  starLevel: number;
  /** Leading breadcrumb label (defaults to "Shop"). */
  crumb?: string;
  onBack: () => void;
};

// Death Star light bars on the right of the room.
const BEAMS: { left: number; opacity: number }[] = [
  { left: 1420, opacity: 0.35 },
  { left: 1545, opacity: 0.6 },
  { left: 1670, opacity: 0.9 },
  { left: 1795, opacity: 0.45 },
];

// Room behind the page: dark ground, light bars, drifting dust.
function Room() {
  return (
    <div className="gx-sc-room" aria-hidden="true">
      {BEAMS.map((beam) => (
        <i key={beam.left} className="gx-sc-beam" style={{ left: beam.left, opacity: beam.opacity }} />
      ))}
      <MenuDust />
    </div>
  );
}

// Fits the 1920×1080 stage when this page is portaled onto the window.
function useStageScale(): number {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const update = () => setScale(Math.min(window.innerWidth / 1920, window.innerHeight / 1080));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return scale;
}

// Full-window Collection page. Covers the map and HUD; chrome uses the shared menu fade.
export function StarCardUnlockInfo({ tierRanks, tier, starLevel, crumb = "Shop", onBack }: StarCardUnlockInfoProps) {
  const tabs = starCardTabs();
  const scale = useStageScale();
  const [tabId, setTabId] = useState(tabs[0]!.id);
  const [closing, setClosing] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  const active = tabs.find((tab) => tab.id === tabId) ?? tabs[0]!;
  const reduced =
    typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Plays the exit fade, then unmounts back to the shop.
  const dismiss = useCallback(() => {
    if (timer.current !== undefined) return;
    playClickSound("soft");
    if (reduced) {
      onBack();
      return;
    }
    setClosing(true);
    timer.current = window.setTimeout(onBack, EXIT_MS);
  }, [onBack, reduced]);

  // Soft-click tab swap; the grid remounts so its enter fade plays.
  const selectTab = useCallback(
    (id: string) => {
      if (id === tabId) return;
      playClickSound("soft");
      setTabId(id);
    },
    [tabId],
  );

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      event.preventDefault();
      dismiss();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [dismiss]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const fade = closing ? " menu-exit-fade" : " menu-enter-fade";

  return createPortal(
    <div className={`gx-sc gx-hit${closing ? " is-closing" : ""}`} role="region" aria-label="Star card unlocks">
      <div className="gx-sc-stage" style={{ transform: `scale(${scale})` }}>
        <Room />
        <div className={`gx-sc-crumb${fade}`} style={closing ? undefined : { animationDelay: "40ms" }}>
          <span>{crumb}</span> / <b>Star card unlocks</b>
        </div>
        <div className={`gx-sc-tabs${fade}`} role="tablist" style={closing ? undefined : { animationDelay: "80ms" }}>
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={tab.id === active.id}
              className={`gx-sc-tab${tab.id === active.id ? " is-on" : ""}`}
              onMouseEnter={playHoverSound}
              onClick={() => selectTab(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        <div className={`gx-sc-panel${fade}`} style={closing ? undefined : { animationDelay: "120ms" }}>
          <div key={active.id} className={reduced ? undefined : "gx-sc-page"}>
            {active.sections.map((section) => (
              <Section key={section.title} section={section} tierRanks={tierRanks} tier={tier} starLevel={starLevel} />
            ))}
          </div>
        </div>
        <aside className={`gx-sc-copy${fade}`} style={closing ? undefined : { animationDelay: "160ms" }}>
          <h2>Star card unlocks</h2>
          <p>Each tier opens more star cards. Locked cards stay locked until you buy their tier.</p>
          <div className="gx-sc-tiers">
            <span>Unlock tier</span>
            {tierRanks.slice(1).map((_, i) => (
              <b key={i} data-level={i + 1} className={i + 1 === tier ? "is-on" : ""}>
                {i + 1}
              </b>
            ))}
          </div>
        </aside>
        <button
          type="button"
          className={`gx-sc-back${fade}`}
          style={closing ? undefined : { animationDelay: "200ms" }}
          onMouseEnter={playHoverSound}
          onClick={dismiss}
        >
          Back
        </button>
      </div>
    </div>,
    document.body,
  );
}

type SectionProps = { section: StarCardSection; tierRanks: number[]; tier: number; starLevel: number };

// One titled grid of cards.
function Section({ section, tierRanks, tier, starLevel }: SectionProps) {
  return (
    <section className="gx-sc-group">
      <h2>{section.title}</h2>
      <div className="gx-sc-grid">
        {section.cards.map((card) => (
          <StarCardTile
            key={card.id}
            card={card}
            tierNumber={cardTier(card, tierRanks)}
            locked={!cardUnlocked(card, tierRanks, tier)}
            starLevel={starLevel}
          />
        ))}
      </div>
    </section>
  );
}

// Rarity frame for a card kind and owned star level.
function frameSrc(kind: StarCardKind, starLevel: number): string {
  const rarity = Math.min(4, Math.max(1, starLevel + 1));
  return gameAsset(`shop/starcards/frames/rarity${rarity}-${kind}.png`);
}

type StarCardTileProps = { card: PreviewCard; tierNumber: number; locked: boolean; starLevel: number };

// One tile: art and rarity frame, or the BF2 locked look, with its unlock tier label.
function StarCardTile({ card, tierNumber, locked, starLevel }: StarCardTileProps) {
  return (
    <div
      className={`gx-sc-card${locked ? " is-locked" : ""}`}
      aria-label={`${locked ? "Locked" : "Unlocked"} star card, tier ${tierNumber}`}
    >
      <img className="gx-sc-art" src={card.art} alt="" draggable={false} />
      <img className="gx-sc-frame" src={frameSrc(card.kind, starLevel)} alt="" draggable={false} />
      {card.kind === "boost" ? (
        <span className="gx-sc-mark" aria-hidden="true">
          +
        </span>
      ) : null}
      {locked ? (
        <span className="gx-sc-lock" aria-hidden="true">
          <svg viewBox="0 0 64 80">
            <path d="M17 36 V24 a15 15 0 0 1 30 0 V36" fill="none" stroke="currentColor" strokeWidth="6.5" strokeLinecap="round" />
            <rect x="10" y="34" width="44" height="38" rx="4" fill="currentColor" />
            <rect x="29.5" y="47" width="5" height="14" rx="1" fill="#05070a" />
          </svg>
        </span>
      ) : null}
      <span className="gx-sc-tier">Tier {tierNumber}</span>
    </div>
  );
}
