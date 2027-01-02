// Top-left commander tracker: both sides' commander, turn-ready, and bad connection state.
import { useEffect, useState, type CSSProperties } from "react";
import { usePlay } from "../app/AppSession.js";
import { useCampaignView } from "../net/hooks/useCampaignView.js";
import { FactionEmblem } from "./FactionEmblem";
import type { CommanderRowView, GalaxyViewState, Side } from "./model/types.js";
import { factionPalette } from "./model/presentation.js";
import { SidePresentation } from "./model/SidePresentation.js";
import "./GalaxyScoreboard.css";

type Factions = GalaxyViewState["factions"];

type Props = {
  commanders: CommanderRowView[];
  factions: Factions;
  viewerSide: Side | null;
};

type CommanderTurnStatus = "Deciding" | "Done" | "Vacant";
type ConnectionBadge = {
  tone: "warn" | "bad";
  label: string;
};

/** Label on a commander row: side name plus AI/Vacant or the commander's handle. */
export function commanderLabel(
  commander: CommanderRowView,
  factions: Factions,
  ai = false,
): string {
  const faction = factions[commander.side];
  if (commander.playerId === null) {
    return `${faction.name} · ${ai ? "AI" : "Vacant"}`;
  }
  return commander.name ? `${faction.name} · ${commander.name}` : faction.name;
}

function rowStatus(c: CommanderRowView, ai = false): CommanderTurnStatus {
  if (c.playerId === null && !ai) return "Vacant";
  return c.done ? "Done" : "Deciding";
}

function StatusMark({ status }: { status: CommanderTurnStatus }) {
  if (status === "Done") {
    return (
      <span className="gx-cmdr-mark gx-cmdr-mark--done" aria-hidden="true">
        <svg viewBox="0 0 12 12" width="10" height="10">
          <path d="M2 6.2 4.8 9 10 3.2" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="square" />
        </svg>
      </span>
    );
  }
  const cls = status === "Deciding" ? "gx-cmdr-mark gx-cmdr-mark--deciding" : "gx-cmdr-mark gx-cmdr-mark--vacant";
  return <span className={cls} aria-hidden="true" />;
}

/** 3-bar signal glyph for bad/losing commander links on the scoreboard. */
function SignalMark({ tone }: { tone: "warn" | "bad" }) {
  return (
    <span className={`gx-cmdr-sig gx-cmdr-sig--${tone}`} aria-hidden="true">
      <i className="b1" />
      <i className="b2" />
      <i className="b3" />
    </span>
  );
}

function connectionBadge(
  commander: CommanderRowView,
  graceLeft: number | null,
): ConnectionBadge | null {
  if (!commander.badConnection || commander.playerId === null) return null;
  if (commander.connectionStatus === "disconnected") {
    return { tone: "bad", label: "Lost link" };
  }
  if (commander.connectionStatus === "losing") {
    const countdown = graceLeft !== null && graceLeft > 0 ? ` · ${graceLeft}s` : "";
    return { tone: "bad", label: `Losing${countdown}` };
  }
  const ms = commander.rttMs !== null ? ` ${commander.rttMs}ms` : "";
  return { tone: "warn", label: `Bad ping${ms}` };
}

type RowProps = {
  commander: CommanderRowView;
  factions: Factions;
  own: boolean;
  /** The AI commands this side. */
  ai: boolean;
};

function CommanderRow({ commander, factions, own, ai }: RowProps) {
  const skin = SidePresentation.instance.visualSkin(commander.side);
  const faction = factions[commander.side];
  const status = rowStatus(commander, ai);
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    setElapsedSec(0);
    if (
      commander.connectionStatus !== "losing" ||
      commander.losingSince === null ||
      (commander.graceSecondsLeft ?? 0) <= 0
    ) {
      return;
    }
    const timer = setInterval(() => {
      setElapsedSec((prev) => prev + 1);
    }, 1000);
    return () => clearInterval(timer);
  }, [commander.connectionStatus, commander.losingSince, commander.graceSecondsLeft]);

  const liveGrace =
    commander.graceSecondsLeft !== null
      ? Math.max(0, commander.graceSecondsLeft - elapsedSec)
      : null;
  const badge = connectionBadge(commander, liveGrace);
  const rowConnClass = badge ? ` is-conn-${badge.tone}` : "";

  return (
    <div
      className={`gx-cmdr-row gx-cmdr--${skin}${own ? " is-own" : ""}${commander.playerId === null && !ai ? " is-vacant" : ""}${rowConnClass}`}
      style={{
        "--side": factionPalette(
          commander.side,
          faction.id,
          factions[commander.side === "a" ? "b" : "a"].id,
        ).hex,
      } as CSSProperties}
    >
      <i className="gx-cmdr-hex" aria-hidden="true">
        <FactionEmblem factionId={faction.id} size={18} />
      </i>
      <span className="gx-cmdr-name">{commanderLabel(commander, factions, ai)}</span>
      {badge ? (
        <span className={`gx-cmdr-st gx-cmdr-st--${badge.tone}`}>
          <SignalMark tone={badge.tone} />
          {badge.label}
        </span>
      ) : (
        <span className={`gx-cmdr-st gx-cmdr-st--${status.toLowerCase()}`}>
          <StatusMark status={status} />
          {status === "Done" ? "Turn over" : status}
        </span>
      )}
    </div>
  );
}

/** Compact scoreboard-style commander status panel in the top-left corner. */
export function GalaxyScoreboard({ commanders, factions, viewerSide }: Props) {
  const play = usePlay();
  const coopSide = useCampaignView((view) => view?.coopSide);
  // Singleplayer's empty seats are all the AI's; co-op's AI plays the side the team does not.
  const aiHolds = (side: CommanderRowView["side"]) => play === "singleplayer" || (play === "coop" && side !== (coopSide ?? "a"));
  return (
    <aside className="gx-cmdr gx-hit" aria-label="Commanders">
      {commanders.map((c) => (
        <CommanderRow
          key={c.side}
          commander={c}
          factions={factions}
          own={viewerSide === c.side}
          ai={aiHolds(c.side)}
        />
      ))}
    </aside>
  );
}
