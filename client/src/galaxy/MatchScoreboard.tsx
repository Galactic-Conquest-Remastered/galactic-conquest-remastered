// Hold-Tab scoreboard over the galaxy map: two faction columns plus observers, read-only.
import { useEffect, useState } from "react";
import type { Side } from "../net/wire/primitives.js";
import { SidePresentation } from "../screens/model/SidePresentation.js";
import { FactionEmblem } from "./FactionEmblem.js";
import type { MatchRosterRowView } from "./model/types.js";
import "../screens/RosterOverlay.css";
import "./MatchScoreboard.css";

type MatchScoreboardProps = {
  roster: MatchRosterRowView[];
  factionNames: Record<Side, string>;
  factionIds?: Record<Side, string>;
  /** Small gray line over the title, like the BF II map name. */
  galaxyName: string;
  campaignName: string;
};

// True when the event target is a text field, where Tab must not open the scoreboard.
function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
  );
}

// Tracks whether Tab is held: keydown shows, keyup or window blur hides, repeats ignored.
export function useHoldTab(): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.repeat || isTyping(e.target)) return;
      setHeld(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === "Tab") setHeld(false);
    };
    const off = () => setHeld(false);
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", off);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", off);
    };
  }, []);
  return held;
}

// Scoreboard overlay in the BF II layout; ignores the pointer so the map underneath stays usable.
export function MatchScoreboard({ roster, factionNames, factionIds, galaxyName, campaignName }: MatchScoreboardProps) {
  const byRank = (a: MatchRosterRowView, b: MatchRosterRowView) =>
    (a.gcRank ?? Number.MAX_SAFE_INTEGER) - (b.gcRank ?? Number.MAX_SAFE_INTEGER);
  const sideA = roster.filter((p) => p.side === "a").sort(byRank);
  const sideB = roster.filter((p) => p.side === "b").sort(byRank);
  const observers = roster.filter((p) => p.side === null);
  const me = roster.find((p) => p.you && p.side !== null);
  return (
    <div className="rs-frame ms-frame" role="region" aria-label="Scoreboard">
      <div className="rs-dim" />
      <div className="rs-ttl">
        <small>{galaxyName}</small>
        <h1>{campaignName}</h1>
      </div>
      <div className="rs-panel">
        <div className="rs-mid" aria-hidden="true" />
        <TeamColumn side="a" title={factionNames.a} factionId={factionIds?.a} players={sideA} />
        <TeamColumn side="b" title={factionNames.b} factionId={factionIds?.b} players={sideB} />
      </div>
      {me ? <MyStats player={me} /> : null}
      {observers.length > 0 ? (
        <div className="rs-obs">
          <div className="rs-obs-hd">Observers · {observers.length}</div>
          <div className="rs-obs-rows">
            {observers.map((player) => (
              <PlayerLine key={player.id} player={player} />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

// One faction column: plain emblem and name, the stat column labels, and the ranked player lines.
function TeamColumn({
  side,
  title,
  factionId,
  players,
}: {
  side: Side;
  title: string;
  factionId?: string;
  players: MatchRosterRowView[];
}) {
  const css = SidePresentation.instance.cssSuffix(side);
  return (
    <div className={`rs-col ms-col${players.some((p) => p.you) ? " is-me" : ""} rs-col--${css}`}>
      <div className="rs-hd">
        {factionId ? (
          <span className="rs-em" aria-hidden="true">
            <FactionEmblem factionId={factionId} size={44} />
          </span>
        ) : null}
        <h2>{title}</h2>
        <span className="rs-lab">Eliminations</span>
        <span className="rs-lab ms-c--score">Score</span>
      </div>
      <div className="rs-rows">
        {players.length === 0 ? (
          <div className="rs-empty">No players</div>
        ) : (
          players.map((player, i) => <PlayerLine key={player.id} player={player} index={i + 1} />)
        )}
      </div>
    </div>
  );
}

// The viewer's own totals under the panel.
function MyStats({ player }: { player: MatchRosterRowView }) {
  const cells: [string, string][] = [
    ["Kills", player.kills.toLocaleString("en-US")],
    ["Assists", player.assists.toLocaleString("en-US")],
    ["Deaths", player.deaths.toLocaleString("en-US")],
    ["K/D", player.kd],
    ["Total score", player.score.toLocaleString("en-US")],
  ];
  return (
    <div className="rs-strip">
      <div className="rs-strip-lb">My stats</div>
      {cells.map(([label, value]) => (
        <div key={label} className="rs-strip-c">
          <b>{value}</b>
          <span>{label}</span>
        </div>
      ))}
    </div>
  );
}

// One player line: GC rank, name, commander flag, eliminations, score.
function PlayerLine({ player, index }: { player: MatchRosterRowView; index?: number }) {
  const rank = player.gcRank ?? index;
  return (
    <div className={`rs-r ms-r${player.you ? " is-you" : ""}`}>
      {rank !== undefined ? <span className="rs-n">{rank}</span> : null}
      <span className="rs-nmz">
        {player.name}
        {player.commander ? <em>Commander</em> : null}
      </span>
      {player.side !== null ? (
        <>
          <span className="rs-c">{player.eliminations.toLocaleString("en-US")}</span>
          <span className="rs-c ms-c--score">{player.score.toLocaleString("en-US")}</span>
        </>
      ) : null}
    </div>
  );
}
