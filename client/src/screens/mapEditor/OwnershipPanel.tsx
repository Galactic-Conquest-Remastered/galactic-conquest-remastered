// Right-hand Ownership menu: pick an owner, drag a box on the map to give it to every world inside, or swap the two sides.
import { useMemo } from "react";
import type { GalaxySide } from "@shared/galaxy/schema.js";
import { factionPalette } from "../../galaxy/model/presentation.js";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import { resolveMatchupKeyDescriptor } from "./galaxyDraft";
import { MatchupSelector } from "./MatchupSelector";
import { Seg } from "./PlanetInspector";

export type PaintOwner = GalaxySide | "none";

type OwnershipPanelProps = {
  matchupKey: string;
  onChangeMatchupKey: (key: string) => void;
  paintOwner: PaintOwner;
  onPaintOwner: (owner: PaintOwner) => void;
  onSwap: () => void;
  onClose: () => void;
};

// Ownership tool panel; the map canvas does the box drag while this panel is open.
export function OwnershipPanel({
  matchupKey,
  onChangeMatchupKey,
  paintOwner,
  onPaintOwner,
  onSwap,
  onClose,
}: OwnershipPanelProps) {
  const matchup = useMemo(() => resolveMatchupKeyDescriptor(matchupKey), [matchupKey]);
  const colorA = factionPalette("a", matchup.factions?.a.id, matchup.factions?.b.id).labelHex;
  const colorB = factionPalette("b", matchup.factions?.b.id, matchup.factions?.a.id).labelHex;
  const scope = matchup.mode === "any" ? "the base galaxy" : "this matchup";

  return (
    <aside className="me-panel me-right me-insp me-own">
      <div className="me-add-head">
        <span className="me-aur">OWNERSHIP</span>
        <div className="me-add-top">
          <h2>Ownership</h2>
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
      <div className="me-insp-body">
        <MatchupSelector matchupKey={matchupKey} onChangeMatchupKey={onChangeMatchupKey} showLegend />
        <div className="me-row">
          <span>Paint as</span>
          <Seg
            value={paintOwner}
            options={[
              { id: "a", label: "Faction A", color: colorA },
              { id: "none", label: "Neutral" },
              { id: "b", label: "Faction B", color: colorB },
            ]}
            onPick={onPaintOwner}
          />
        </div>
        <p className="me-own-note">
          Drag a box on the map to give every world inside it this owner, or click one world. Changes apply to {scope}.
        </p>
        <div className="me-foot-act">
          <button
            type="button"
            className="me-btn"
            title="Faction A worlds become Faction B and the other way round; capitals and fleet starts go with them."
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              onSwap();
            }}
          >
            Swap Faction A and B
          </button>
        </div>
      </div>
    </aside>
  );
}
