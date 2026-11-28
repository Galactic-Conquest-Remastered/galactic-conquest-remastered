// Shared two-card BF II era-style menu frame with card burst transitions.
import { Fragment, useState } from "react";
import { getPlayerDisplayName } from "../campaigns";
import { useCardTransit } from "../ui/CardBurst";
import { CardHover } from "../ui/CardHover";
import { UserRoundIcon } from "../ui/icons";
import { ScrambleText } from "../ui/ScrambleText";
import { playHoverSound } from "../ui/sounds";
import "../ui/menuMotion.css";
import "./HostSelectScreen.css";
import "./HostChoiceScreen.css";

export type TwoCardOption = {
  id: string;
  title: string;
  /** Short breadcrumb step while hovered (for example "New"); defaults to the title. */
  crumb?: string;
  body: string;
  stat: string;
  art: string;
  disabled?: boolean;
  disabledReason?: string;
  onOpen: () => void;
};

type TwoCardChoiceScreenProps = {
  crumbs: readonly string[];
  cards: readonly [TwoCardOption, TwoCardOption];
  onBack: () => void;
};

// Renders a two-card mode picker with BF2 chrome, card decode, and card-burst exit.
export function TwoCardChoiceScreen({ crumbs, cards, onBack }: TwoCardChoiceScreenProps) {
  const [selected, setSelected] = useState<string | null>(null);
  const { burstThen, backThen, takeDecode } = useCardTransit();
  const [decode] = useState(takeDecode);

  // Opens the target screen after playing the card burst transition.
  function open(card: TwoCardOption, el: HTMLElement) {
    if (card.disabled) return;
    burstThen(el, card.onOpen);
  }

  return (
    <div className="hs-frame" data-card-root="">
      <div className="menu-chrome">
        <div className={`hs-prof${decode ? " card-arrive" : ""}`}>
          <span className="hs-av" aria-hidden="true">
            <UserRoundIcon size={20} />
          </span>
          <span className="hs-nm">{getPlayerDisplayName()}</span>
        </div>
        <div className={`hs-crumb${decode ? " card-arrive" : ""}`}>
          Galactic Conquest
          {crumbs.map((part, index) => (
            <Fragment key={part}>
              <i>/</i>
              {index === crumbs.length - 1 && !selected ? <b>{part}</b> : part}
            </Fragment>
          ))}
          {selected ? (
            <>
              <i>/</i>
              <b>{selected}</b>
            </>
          ) : null}
        </div>

        <div className="hc-row">
          {cards.map((card, index) => (
            <ChoicePlate
              key={card.id}
              card={card}
              delayMs={decode ? index * 180 : 60 + index * 70}
              decode={decode}
              onSelect={() => setSelected(card.crumb ?? card.title)}
              onLeave={() => setSelected(null)}
              onOpen={(el) => open(card, el)}
            />
          ))}
        </div>

        <div className={`hs-acts${decode ? " card-arrive" : ""}`}>
          <button
            type="button"
            className="hs-btn"
            onMouseEnter={playHoverSound}
            onClick={() => backThen(onBack)}
          >
            Back
          </button>
        </div>
      </div>
    </div>
  );
}

type ChoicePlateProps = {
  card: TwoCardOption;
  delayMs: number;
  decode: boolean;
  onSelect: () => void;
  onLeave: () => void;
  onOpen: (el: HTMLElement) => void;
};

// One era-style card plate: art fill, scramble copy, and bottom footer bar.
function ChoicePlate({
  card,
  delayMs,
  decode,
  onSelect,
  onLeave,
  onOpen,
}: ChoicePlateProps) {
  const enter = decode ? " card-decode" : " menu-enter-fade";
  const reason = card.disabled ? card.disabledReason ?? "" : "";

  return (
    <button
      type="button"
      className={`hc-card${enter}`}
      style={{ animationDelay: `${delayMs}ms`, ["--decode-delay" as string]: `${delayMs}ms` }}
      disabled={card.disabled}
      onMouseEnter={() => {
        playHoverSound();
        if (!card.disabled) onSelect();
      }}
      onMouseLeave={onLeave}
      onClick={(event) => {
        if (card.disabled) return;
        onOpen(event.currentTarget);
      }}
    >
      <div className="hc-art" aria-hidden="true">
        <img className="hc-art-fill" src={card.art} alt="" />
      </div>
      <div className="hc-sc" aria-hidden="true" />
      <CardHover />
      <div className="hc-tx">
        {decode ? (
          <>
            <ScrambleText className="hc-aur" text={card.title} delayMs={delayMs} />
            <ScrambleText as="h2" text={card.title} delayMs={delayMs} />
            <ScrambleText as="p" text={card.body} delayMs={delayMs + 40} />
            <div className="hc-foot">
              <ScrambleText className="hc-stat" text={card.stat} delayMs={delayMs + 80} />
              {reason ? <ScrambleText className="hc-reason" text={reason} delayMs={delayMs + 80} /> : null}
            </div>
          </>
        ) : (
          <>
            <div className="hc-aur">{card.title}</div>
            <h2>{card.title}</h2>
            <p>{card.body}</p>
            <div className="hc-foot">
              <span className="hc-stat">{card.stat}</span>
              {reason ? <span className="hc-reason">{reason}</span> : null}
            </div>
          </>
        )}
      </div>
    </button>
  );
}
