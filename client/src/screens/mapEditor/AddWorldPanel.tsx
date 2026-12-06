// Right-hand Add World menu with two pages: Planet Types and Battlefront II preset planets (with uniform mode distributions).
import { useMemo, useState } from "react";
import { PlanetIcon } from "../../galaxy/planets/planetThumbnails";
import { ScrollFadeBox } from "../../ui/ScrollFadeBox";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import { lookInfo } from "./biomeMap";
import {
  BF2_PLANET_PRESETS,
  PLANET_TYPE_PRESETS,
  uniformBattleOptionsForBf2Map,
  type PlanetPreset,
} from "./planetPresets";

export const BLANK_WORLD: PlanetPreset = PLANET_TYPE_PRESETS[0]!;

type AddPage = "types" | "bf2";

type AddWorldPanelProps = {
  armedId: string;
  onArm: (preset: PlanetPreset) => void;
  onClose: () => void;
};

// Two-page right-hand panel: Page 1 for generic planet types, Page 2 for Battlefront II planets with uniform mode distributions.
export function AddWorldPanel({ armedId, onArm, onClose }: AddWorldPanelProps) {
  const [page, setPage] = useState<AddPage>(() =>
    BF2_PLANET_PRESETS.some((p) => p.id === armedId) ? "bf2" : "types",
  );
  const [query, setQuery] = useState("");

  const sourceList = page === "types" ? PLANET_TYPE_PRESETS : BF2_PLANET_PRESETS;
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return sourceList;
    return sourceList.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        p.region.toLowerCase().includes(q) ||
        (p.look ? lookInfo(p.look).label.toLowerCase().includes(q) : false),
    );
  }, [query, sourceList]);

  return (
    <aside className="me-panel me-right me-add">
      <div className="me-add-head">
        <span className="me-aur">ADD WORLD</span>
        <div className="me-add-top">
          <h2>Add world</h2>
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

        <div className="me-add-pages">
          <button
            type="button"
            className={`me-sub${page === "types" ? " is-on" : ""}`}
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              setPage("types");
              if (!PLANET_TYPE_PRESETS.some((p) => p.id === armedId)) {
                onArm(PLANET_TYPE_PRESETS[0]!);
              }
            }}
          >
            Planet types
          </button>
          <button
            type="button"
            className={`me-sub${page === "bf2" ? " is-on" : ""}`}
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              setPage("bf2");
              if (!BF2_PLANET_PRESETS.some((p) => p.id === armedId)) {
                onArm(BF2_PLANET_PRESETS[0]!);
              }
            }}
          >
            Battlefront II
          </button>
        </div>

        <input
          type="text"
          className="me-input"
          placeholder={page === "types" ? "Filter planet types..." : "Search Battlefront II planets..."}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      </div>

      <ScrollFadeBox className="me-add-list">
        {rows.map((preset) => {
          const typeLabel = preset.look ? lookInfo(preset.look).label : "Waypoint";
          const modeCount = preset.battleMap
            ? uniformBattleOptionsForBf2Map(preset.battleMap).length
            : 0;
          const metaLabel =
            page === "bf2"
              ? `${typeLabel} · ${modeCount} ${modeCount === 1 ? "mode" : "modes"}`
              : preset.region;
          return (
            <button
              key={preset.id}
              type="button"
              className={`me-add-row${preset.id === armedId ? " is-on" : ""}`}
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("soft");
                onArm(preset);
              }}
            >
              {preset.look ? <PlanetIcon look={preset.look} /> : <span className="me-add-dot" aria-hidden="true" />}
              <span className="me-add-name">{preset.name}</span>
              <span className="me-add-meta">{metaLabel}</span>
            </button>
          );
        })}
        {rows.length === 0 ? <div className="me-empty">No worlds match.</div> : null}
      </ScrollFadeBox>
    </aside>
  );
}
