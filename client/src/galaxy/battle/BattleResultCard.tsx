// Victory, defeat, or spectator line after a Kyber match. Shows the battle that just resolved, even if
// the server has already chained straight into a new one — visibility is owned by the parent (keyed per
// historyCount), not by whether a new fight is also currently live.
import { useEffect } from "react";
import type { BattleLastResultView } from "../model/types.js";
import { factionPalette } from "../model/presentation.js";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import { VictoryBanner } from "./VictoryBanner";

/** How long a spectator's non-auto-dismissing card stays up before the next battle's banner may show. */
const SPECTATOR_AUTO_DISMISS_MS = 4200;

type Props = {
  result: BattleLastResultView;
  winnerFactionId?: string;
  loserFactionId?: string;
  /** Name of the viewer's own faction, shown on victory/defeat banners. */
  viewerFactionName?: string;
  /** Called once this card's display time (or an explicit close) ends, releasing the next battle's banner. */
  onDismiss: () => void;
};

// Headline and tone for the viewer's outcome.
function resultTitle(outcome: BattleLastResultView["outcome"]): { title: string; tone: string } {
  if (outcome === "defeat") return { title: "Defeat", tone: "defeat" };
  return { title: "Victory", tone: "victory" };
}

// Result card for the battle that just ended; the parent remounts it (new `key`) per historyCount.
export function BattleResultCard({ result, winnerFactionId, loserFactionId, viewerFactionName, onDismiss }: Props) {
  if (result.outcome === "spectator") {
    return (
      <SpectatorResultCard
        result={result}
        winnerFactionId={winnerFactionId}
        loserFactionId={loserFactionId}
        onDismiss={onDismiss}
      />
    );
  }
  // The banner always names the viewer's own team, never the opponent that won a defeat.
  return <VictoryBanner tone={result.outcome} factionName={viewerFactionName ?? result.winnerName} onDismiss={onDismiss} />;
}

// Dismissible "<faction> won" line for a non-participant; auto-dismisses too, so it never blocks the
// next battle's banner if the viewer does not click it away.
function SpectatorResultCard({ result, winnerFactionId, loserFactionId, onDismiss }: Omit<Props, "result"> & { result: BattleLastResultView }) {
  useEffect(() => {
    const timer = window.setTimeout(onDismiss, SPECTATOR_AUTO_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [onDismiss]);
  const winnerHex = factionPalette(result.winner, winnerFactionId, loserFactionId).labelHex;
  const showStats = result.eliminations != null && result.deaths != null;
  return (
    <div className="bt-slot">
      <article
        className="bt-result bt-result--spectator menu-enter-fade gx-hit"
        role="status"
        style={{ ["--bt-accent" as string]: winnerHex }}
      >
        <button
          type="button"
          className="bt-x"
          aria-label="Dismiss"
          onMouseEnter={playHoverSound}
          onClick={() => {
            playClickSound("soft");
            onDismiss();
          }}
        >
          ×
        </button>
        <div className="bt-aur" aria-hidden="true">
          {resultTitle(result.outcome).title}
        </div>
        <h2>{result.winnerName} won</h2>
        {result.label ? <p className="bt-label">{result.label}</p> : null}
        {showStats ? (
          <p className="bt-stats">
            {result.eliminations} eliminations · {result.deaths} deaths
          </p>
        ) : null}
      </article>
    </div>
  );
}
