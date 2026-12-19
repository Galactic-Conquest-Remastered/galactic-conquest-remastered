// Campaign tab on the galaxy map: Overview (campaign facts, personal record, active bonuses) and History (per-turn graphs) subtabs.
import { useEffect, useState } from "react";
import { useIsSingleplayer, useJoinCode } from "../app/AppSession.js";
import { CopyJoinCodeButton } from "../ui/CopyJoinCodeButton";
import { playClickSound, playHoverSound } from "../ui/sounds.js";
import { CampaignHistory } from "./campaign/CampaignHistory.js";
import type { CampaignViewState } from "./model/types.js";
import { ScreenBackdrop } from "./ScreenBackdrop";
import "./CampaignPanel.css";

/** The Campaign tab's subtabs, in strip order. */
const SUBTABS = [
  { id: "overview", label: "Overview" },
  { id: "history", label: "History" },
] as const;

type Subtab = (typeof SUBTABS)[number]["id"];

type CampaignPanelProps = {
  campaign: CampaignViewState;
  /** Optional: Escape leaves campaign. No Back button is rendered. */
  onBack?: () => void;
};

// Campaign tab: subtab strip over the campaign box; Overview has the campaign header, History is the graph alone.
export function CampaignPanel({ campaign, onBack }: CampaignPanelProps) {
  const [subtab, setSubtab] = useState<Subtab>("overview");

  // Escape returns to Move fleet; HUD tabs also leave.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onBack?.();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onBack]);

  return (
    <section className="gx-camp" aria-label="Campaign">
      <ScreenBackdrop />
      <div className="gx-camp-col">
        <div className="gx-camp-tabs gx-hit" role="tablist">
          {SUBTABS.map((item, index) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={subtab === item.id}
              className={`menu-enter-fade${subtab === item.id ? " is-on" : ""}`}
              style={{ animationDelay: `${120 + index * 40}ms` }}
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("soft");
                setSubtab(item.id);
              }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div className="gx-camp-box gx-hit">
          {subtab === "history" ? (
            <CampaignHistory trends={campaign.trends} battlefrontPlus={campaign.battlefrontPlus} />
          ) : (
            <Overview campaign={campaign} />
          )}
        </div>
      </div>
    </section>
  );
}

type OverviewProps = { campaign: CampaignViewState };

// Overview subtab: campaign header (name, galaxy, planets, time played, join code), personal record and active bonuses.
function Overview({ campaign }: OverviewProps) {
  const singleplayer = useIsSingleplayer();
  const joinCode = useJoinCode().trim();
  const r = campaign.personalRecord;
  const rankValue = r.gcRank !== null ? `#${r.gcRank}` : "-";
  const rankLabel =
    r.gcRank !== null
      ? r.totalRanked === 1
        ? "of 1 player in campaign"
        : `of ${r.totalRanked} players in campaign`
      : "Observer";
  const avgPlacement =
    r.avgPlacement !== null ? r.avgPlacement.toFixed(1) : "-";

  return (
    <>
      <header className="gx-camp-hd">
        <div>
          <div className="gx-camp-aur">Campaign</div>
          <h2>{campaign.settings.campaignName}</h2>
        </div>
        <div className="gx-camp-meta">
          <div>
            <small>Galaxy</small>
            <b>{campaign.settings.galaxyName}</b>
          </div>
          <div>
            <small>Planets</small>
            <b>
              {campaign.planetsOwned} of {campaign.planetsTotal}
            </b>
          </div>
          <div>
            <small>Time played</small>
            <b>{r.timePlayed}</b>
          </div>
          {!singleplayer ? (
            <CopyJoinCodeButton joinCode={joinCode || null} className="gx-camp-copy" />
          ) : null}
        </div>
      </header>
      <div className="gx-camp-body">
        <div className="gx-camp-left">
          <div className="gx-camp-k">Your record</div>
          {!singleplayer ? (
            <div className="gx-camp-rank">
              <b>{rankValue}</b>
              <small>{rankLabel}</small>
            </div>
          ) : null}
          <div className={`gx-camp-tiles gx-camp-tiles--grid${singleplayer ? " is-sp" : ""}`}>
            <Tile label="Elims" value={r.eliminations} />
            <Tile label="Kills" value={r.kills} />
            <Tile label="Assists" value={r.assists} />
            <Tile label="Deaths" value={r.deaths} />
            <Tile label="K/D" value={r.kd} />
            <Tile label="Score" value={r.score.toLocaleString("en-US")} />
            <Tile label="Avg place" value={avgPlacement} />
            <Tile label="Battles won" value={r.battlesWon} />
            <Tile label="Battles lost" value={r.battlesLost} />
          </div>
        </div>
        <div className="gx-camp-right">
          <div className="gx-camp-k">
            Active bonuses <span>{campaign.activeBonuses.length}</span>
          </div>
          <div className="gx-camp-bonuses">
            {campaign.activeBonuses.length === 0 ? (
              <div className="gx-camp-empty">No active bonuses</div>
            ) : (
              campaign.activeBonuses.map((bonus) => (
                <div key={bonus.key} className="gx-camp-ur">
                  <span>
                    {bonus.label}
                    <small>{bonus.source}</small>
                  </span>
                  <b>{bonus.value}</b>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </>
  );
}

type TileProps = { label: string; value: string | number };

// A stat box: number over a small label.
function Tile({ label, value }: TileProps) {
  return (
    <div className="gx-camp-tile">
      <b>{value}</b>
      <small>{label}</small>
    </div>
  );
}
