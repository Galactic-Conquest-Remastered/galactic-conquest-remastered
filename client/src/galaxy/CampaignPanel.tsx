// Campaign overview tab on the galaxy map: campaign facts, personal record, active bonuses.
import { useEffect } from "react";
import { useIsSingleplayer, useJoinCode } from "../app/AppSession.js";
import { CopyJoinCodeButton } from "../ui/CopyJoinCodeButton";
import type { CampaignViewState } from "./model/types.js";
import { ScreenBackdrop } from "./ScreenBackdrop";
import "./CampaignPanel.css";

type CampaignPanelProps = {
  campaign: CampaignViewState;
  /** Optional: Escape leaves campaign. No Back button is rendered. */
  onBack?: () => void;
};

// Campaign overview: header facts, a personal record column, and a scrollable bonus list.
export function CampaignPanel({ campaign, onBack }: CampaignPanelProps) {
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
      <div className="gx-camp-box gx-hit">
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
      </div>
    </section>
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
