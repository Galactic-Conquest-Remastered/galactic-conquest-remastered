// Galaxy settings right-hand side pane: identity, global scale, default zoom, matchup selector, fleet battles, starts, import/export.
import { useMemo, useRef } from "react";
import type { GalaxySide } from "@shared/galaxy/schema.js";
import { ScrollFadeBox } from "../../ui/ScrollFadeBox";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import {
  getEffectiveFleetStart,
  primaryBattlePair,
  slugifyId,
  type EditorGalaxyDraft,
} from "./galaxyDraft";
import { MatchupSelector } from "./MatchupSelector";
import { MeSlider } from "./MeSlider";

type GalaxySettingsDialogProps = {
  draft: EditorGalaxyDraft;
  matchupKey: string;
  onChangeMatchupKey: (key: string) => void;
  onResetMatchup: (key: string) => void;
  onChange: (patch: Partial<EditorGalaxyDraft>) => void;
  onSetFleetStart: (side: GalaxySide, planetId: string) => void;
  onChooseSpace: () => void;
  onChooseFallback: () => void;
  onImport: (file: File) => void;
  onExport: () => void;
  onClose: () => void;
};

// Renders the Galaxy settings right-hand side pane over the unblurred 3D scene so scale and zoom changes show live.
export function GalaxySettingsDialog({
  draft,
  matchupKey,
  onChangeMatchupKey,
  onResetMatchup,
  onChange,
  onSetFleetStart,
  onChooseSpace,
  onChooseFallback,
  onImport,
  onExport,
  onClose,
}: GalaxySettingsDialogProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const space = primaryBattlePair(draft.spaceBattle);
  const capturable = draft.planets.filter((p) => p.capturable);
  const effFleetStart = useMemo(
    () => getEffectiveFleetStart(draft, matchupKey),
    [draft, matchupKey],
  );
  const hasMatchupOverride = matchupKey !== "any" && Boolean(draft.matchups[matchupKey]);

  return (
    <aside className="me-panel me-right me-insp me-settings-pane" aria-label="Galaxy settings">
      <div className="me-add-head">
        <span className="me-aur">GALAXY SETTINGS</span>
        <div className="me-add-top">
          <h2>Galaxy settings</h2>
          <button
            type="button"
            className="me-inline-act"
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              onClose();
            }}
          >
            Done
          </button>
        </div>
      </div>

      <ScrollFadeBox className="me-insp-body">
        <div className="me-row">
          <span>Name</span>
          <input
            className="me-input"
            value={draft.name}
            onChange={(e) => onChange({ name: e.currentTarget.value })}
          />
        </div>
        <div className="me-row">
          <span>ID</span>
          <input
            className="me-input"
            value={draft.id}
            onChange={(e) => onChange({ id: slugifyId(e.currentTarget.value, "custom") })}
          />
        </div>
        <div className="me-row">
          <span>Planet scale</span>
          <MeSlider
            min={0.25}
            max={3}
            step={0.05}
            value={draft.planetScale}
            label={`${draft.planetScale.toFixed(2)}×`}
            ariaLabel="Planet scale"
            onChange={(planetScale) => onChange({ planetScale })}
          />
        </div>
        <div className="me-row">
          <span>Camera zoom</span>
          <MeSlider
            min={15}
            max={150}
            step={1}
            value={draft.cameraZoom}
            label={`${Math.round(draft.cameraZoom)}`}
            ariaLabel="Default camera zoom"
            onChange={(cameraZoom) => onChange({ cameraZoom })}
          />
        </div>
        <MatchupSelector
          matchupKey={matchupKey}
          onChangeMatchupKey={onChangeMatchupKey}
          showLegend
        />
        {hasMatchupOverride ? (
          <div className="me-foot-act">
            <button
              type="button"
              className="me-btn"
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("soft");
                onResetMatchup(matchupKey);
              }}
            >
              Reset matchup to Any faction defaults
            </button>
          </div>
        ) : null}
        <div className="me-row">
          <span>Space battle</span>
          <button
            type="button"
            className="me-match-pick me-match-pick--row"
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              onChooseSpace();
            }}
          >
            <b>{space ? space.map : "Choose"}</b>
            <span>{space ? space.gamemode : ""}</span>
          </button>
        </div>
        <div className="me-row">
          <span>Fallback battle</span>
          <button
            type="button"
            className="me-match-pick me-match-pick--row"
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              onChooseFallback();
            }}
          >
            <b>{draft.fallbackBattle ? draft.fallbackBattle.map : "None"}</b>
            <span>{draft.fallbackBattle ? draft.fallbackBattle.gamemode : ""}</span>
          </button>
        </div>
        {(["a", "b"] as const).map((side) => (
          <div key={side} className={`me-row${side === "b" ? " me-row--last" : ""}`}>
            <span>Faction {side.toUpperCase()} fleet</span>
            <select
              className="me-select"
              value={effFleetStart[side]}
              onChange={(e) => onSetFleetStart(side, e.currentTarget.value)}
            >
              {capturable.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        ))}
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) onImport(file);
          }}
        />
      </ScrollFadeBox>

      <div className="me-insp-foot me-settings-io">
        <button
          type="button"
          className="me-btn"
          onMouseEnter={playHoverSound}
          onClick={() => {
            playClickSound("soft");
            fileRef.current?.click();
          }}
        >
          Import
        </button>
        <button
          type="button"
          className="me-btn"
          onMouseEnter={playHoverSound}
          onClick={() => {
            playClickSound("soft");
            onExport();
          }}
        >
          Export
        </button>
      </div>
    </aside>
  );
}
