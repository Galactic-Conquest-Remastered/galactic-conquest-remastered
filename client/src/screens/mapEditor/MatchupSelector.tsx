// Campaign-settings-inspired Matchup selector (Any / Preset stepper).
import { useMemo } from "react";
import { ShippedCatalog } from "../../app/ShippedCatalog.js";
import { factionPalette } from "../../galaxy/model/presentation.js";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import { resolveMatchupKeyDescriptor } from "./galaxyDraft";

type MatchupMode = "any" | "preset";

type MatchupSelectorProps = {
  matchupKey: string;
  onChangeMatchupKey: (key: string) => void;
  showLegend?: boolean;
};

// Renders a Battlefront II arrow stepper (`◄ VALUE ►`).
export function MeStepper({
  value,
  prevLabel,
  nextLabel,
  onPrev,
  onNext,
}: {
  value: string;
  prevLabel: string;
  nextLabel: string;
  onPrev: () => void;
  onNext: () => void;
}) {
  return (
    <div className="me-step">
      <button
        type="button"
        aria-label={prevLabel}
        onMouseEnter={playHoverSound}
        onClick={() => {
          playClickSound("soft");
          onPrev();
        }}
      />
      <b>
        <span>{value}</span>
      </b>
      <button
        type="button"
        aria-label={nextLabel}
        onMouseEnter={playHoverSound}
        onClick={() => {
          playClickSound("soft");
          onNext();
        }}
      />
    </div>
  );
}

// Lets users switch between Any faction defaults and canonical supported matchup presets.
export function MatchupSelector({
  matchupKey,
  onChangeMatchupKey,
  showLegend = true,
}: MatchupSelectorProps) {
  const catalog = ShippedCatalog.instance;
  const presets = useMemo(() => catalog.listMatchupPresets(), [catalog]);
  const resolved = useMemo(() => resolveMatchupKeyDescriptor(matchupKey), [matchupKey]);
  const mode: MatchupMode = resolved.mode;

  const activeFactions = resolved.factions ?? {
    a: presets[0]?.factions.a ?? { id: "rebel-alliance", name: "Rebel Alliance" },
    b: presets[0]?.factions.b ?? { id: "galactic-empire", name: "Galactic Empire" },
  };
  const colorA = factionPalette("a", activeFactions.a.id, activeFactions.b.id).labelHex;
  const colorB = factionPalette("b", activeFactions.b.id, activeFactions.a.id).labelHex;

  function stepPreset(dir: -1 | 1) {
    if (presets.length === 0) return;
    const curIdx = presets.findIndex(
      (p) => `${p.factions.a.id}@${p.factions.b.id}` === resolved.key,
    );
    const start = curIdx < 0 ? 0 : curIdx;
    const next = presets[(start + dir + presets.length) % presets.length];
    if (next) onChangeMatchupKey(`${next.factions.a.id}@${next.factions.b.id}`);
  }

  function pickMode(nextMode: MatchupMode) {
    if (nextMode === "any") {
      onChangeMatchupKey("any");
      return;
    }
    if (resolved.mode === "preset") return;
    const first = presets[0];
    if (first) onChangeMatchupKey(`${first.factions.a.id}@${first.factions.b.id}`);
  }

  return (
    <>
      <div className="me-row">
        <span>Matchup</span>
        <div className="me-seg" style={{ gridTemplateColumns: "repeat(2, 1fr)" }}>
          {(
            [
              { id: "any", label: "Any" },
              { id: "preset", label: "Preset" },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={mode === opt.id ? "is-on" : ""}
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("soft");
                pickMode(opt.id);
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {mode === "preset" && presets.length > 0 ? (
        <>
          <div className="me-row">
            <span>Preset</span>
            <MeStepper
              value={resolved.presetName ?? presets[0]!.name}
              prevLabel="Previous matchup preset"
              nextLabel="Next matchup preset"
              onPrev={() => stepPreset(-1)}
              onNext={() => stepPreset(1)}
            />
          </div>
          {showLegend ? (
            <div className="me-matchup-legend">
              <span>
                <i style={{ background: colorA }} />
                {activeFactions.a.name}
              </span>
              <span>
                <i style={{ background: colorB }} />
                {activeFactions.b.name}
              </span>
            </div>
          ) : null}
        </>
      ) : null}
    </>
  );
}
