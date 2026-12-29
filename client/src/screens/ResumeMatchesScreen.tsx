// Lists remote campaigns this player joined. Each row pings its server for live status; online rows join.
import { useEffect, useState } from "react";
import { PLAY_LABELS } from "@shared/game/play.js";
import { pingServer, type PingResult } from "../app/ServerPing";
import {
  getPlayerDisplayName,
  listRunningMatches,
  type RunningMatch,
} from "../campaigns";
import { UserRoundIcon } from "../ui/icons";
import { playClickSound, playHoverSound } from "../ui/sounds";
import "../ui/menuMotion.css";
import "./ResumeMatchesScreen.css";

type ResumeMatchesScreenProps = {
  onBack: () => void;
  onJoin: (match: RunningMatch) => void;
};

// How often open rows are pinged while the screen is up.
const PING_INTERVAL_MS = 15000;

// Running-match list. Online rows join; offline rows show their last known state.
export function ResumeMatchesScreen({ onBack, onJoin }: ResumeMatchesScreenProps) {
  const [matches] = useState<RunningMatch[]>(() => listRunningMatches());
  const [results, setResults] = useState<Record<string, PingResult | undefined>>({});

  // Pings every row now and then until the screen closes.
  useEffect(() => {
    let cancelled = false;
    const pingAll = () => {
      for (const match of matches) {
        void pingServer(match.origin, match.id).then((result) => {
          if (!cancelled) setResults((prev) => ({ ...prev, [match.id]: result }));
        });
      }
    };
    pingAll();
    const timer = window.setInterval(pingAll, PING_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [matches]);

  return (
    <div className="rm-frame">
      <div className="rm-prof">
        <span className="rm-av" aria-hidden="true">
          <UserRoundIcon size={20} />
        </span>
        <span className="rm-nm">{getPlayerDisplayName()}</span>
      </div>
      <div className="rm-crumb">
        Galactic Conquest
        <i>/</i>
        <b>Resume</b>
      </div>

      <div className="rm-box">
        <div className="rm-hd">
          <h2>Joined matches · {matches.length}</h2>
          <i className="rm-ln" />
        </div>
        <div className="rm-rows">
          {matches.map((match, index) => (
            <MatchRow
              key={match.id}
              match={match}
              result={results[match.id]}
              delayMs={60 + index * 70}
              onJoin={onJoin}
            />
          ))}
        </div>
      </div>

      <div className="rm-acts">
        <button
          type="button"
          className="rm-btn"
          onMouseEnter={playHoverSound}
          onClick={() => {
            playClickSound("soft");
            onBack();
          }}
        >
          Back
        </button>
      </div>
    </div>
  );
}

type MatchRowProps = {
  match: RunningMatch;
  result: PingResult | undefined;
  delayMs: number;
  onJoin: (match: RunningMatch) => void;
};

// One joined campaign with its live status. Only online rows can be joined.
function MatchRow({ match, result, delayMs, onJoin }: MatchRowProps) {
  const online = result?.online === true;
  const info = result?.online ? result.info : undefined;
  const factions = info ? `${info.factions.a.name} vs ${info.factions.b.name}` : match.matchup;
  const galaxy = info?.galaxy
    ? `${info.galaxy.name} · ${info.galaxy.planetCount} planets`
    : match.galaxy;
  const players = info ? `${info.players}/${info.max}` : `${match.players}/${match.maxPlayers}`;
  const status = result === undefined ? "Checking" : online ? "Online" : "Offline";
  return (
    <button
      type="button"
      className="rm-row menu-enter-fade"
      style={{ animationDelay: `${delayMs}ms` }}
      disabled={!online}
      onMouseEnter={playHoverSound}
      onClick={() => {
        playClickSound("soft");
        onJoin(match);
      }}
    >
      <span className="rm-row-name">
        {match.name} <span className={`rm-status is-${status.toLowerCase()}`}>{status}</span>
      </span>
      <span className="rm-row-meta">
        {PLAY_LABELS[info?.play ?? match.play]} · {galaxy} · {players} players · turn {match.turn}
      </span>
      <span className="rm-row-era">{factions}</span>
    </button>
  );
}
