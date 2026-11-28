// Campaign-settings-inspired Matchup selector (Any / Preset / Custom steppers) replacing the long native dropdown.
import { useEffect, useMemo, useState } from "react";
import { ShippedCatalog } from "../../app/ShippedCatalog.js";
import { factionPalette } from "../../galaxy/model/presentation.js";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import { resolveMatchupKeyDescriptor } from "./galaxyDraft";

type MatchupMode = "any" | "preset" | "custom";

type MatchupSelectorProps = {
  matchupKey: string;
  onChangeMatchupKey: (key: string) => void;
  showLegend?: boolean;
};

// Renders a Battlefront II arrow stepper (`◄ VALUE ►`) with optional faction color swatch.
function MeStepper({
  value,
  color,
  prevLabel,
  nextLabel,
  onPrev,
  onNext,
}: {
  value: string;
  color?: string;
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
        {color ? <i className="me-seg-dot" style={{ background: color }} /> : null}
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

// Lets users switch between Any faction defaults, classic era Presets, or Custom Faction A / B steppers.
export function MatchupSelector({
  matchupKey,
  onChangeMatchupKey,
  showLegend = true,
}: MatchupSelectorProps) {
  const catalog = ShippedCatalog.instance;
  const presets = useMemo(() => catalog.listMatchupPresets(), [catalog]);
  const factions = useMemo(() => catalog.listFactions(), [catalog]);
  const resolved = useMemo(() => resolveMatchupKeyDescriptor(matchupKey), [matchupKey]);
  const [mode, setMode] = useState<MatchupMode>(() => resolved.mode);

  // Syncs local Custom/Preset/Any mode whenever external matchupKey switches to an incompatible mode.
  useEffect(() => {
    setMode((cur) => {
      if (resolved.mode === "any") return "any";
      if (resolved.mode === "custom") return "custom";
      return cur === "custom" ? "custom" : "preset";
    });
  }, [resolved.mode]);

  const activeFactions = resolved.factions ?? {
    a: presets[0]?.factions.a ?? { id: "rebel-alliance", name: "Rebel Alliance" },
    b: presets[0]?.factions.b ?? { id: "galactic-empire", name: "Galactic Empire" },
  };
  const colorA = factionPalette("a", activeFactions.a.id).labelHex;
  const colorB = factionPalette("b", activeFactions.b.id).labelHex;

  function stepPreset(dir: -1 | 1) {
    if (presets.length === 0) return;
    const curIdx = presets.findIndex(
      (p) => `${p.factions.a.id}@${p.factions.b.id}` === resolved.key,
    );
    const start = curIdx < 0 ? 0 : curIdx;
    const next = presets[(start + dir + presets.length) % presets.length];
    if (next) onChangeMatchupKey(`${next.factions.a.id}@${next.factions.b.id}`);
  }

  function stepFaction(side: "a" | "b", dir: -1 | 1) {
    const otherId = side === "a" ? activeFactions.b.id : activeFactions.a.id;
    const currentId = activeFactions[side].id;
    const candidates = factions.map((f) => f.id).filter((id) => id !== otherId);
    if (candidates.length === 0) return;
    const idx = candidates.indexOf(currentId);
    const start = idx < 0 ? 0 : idx;
    const nextId = candidates[(start + dir + candidates.length) % candidates.length] ?? currentId;
    const nextA = side === "a" ? nextId : activeFactions.a.id;
    const nextB = side === "b" ? nextId : activeFactions.b.id;
    onChangeMatchupKey(`${nextA}@${nextB}`);
  }

  function pickMode(nextMode: MatchupMode) {
    setMode(nextMode);
    if (nextMode === "any") {
      onChangeMatchupKey("any");
      return;
    }
    if (nextMode === "preset") {
      if (resolved.mode === "preset") return;
      const first = presets[0];
      if (first) onChangeMatchupKey(`${first.factions.a.id}@${first.factions.b.id}`);
      return;
    }
    if (resolved.mode === "any") {
      const first = presets[0];
      if (first) onChangeMatchupKey(`${first.factions.a.id}@${first.factions.b.id}`);
    }
  }

  return (
    <>
      <div className="me-row">
        <span>Matchup</span>
        <div className="me-seg" style={{ gridTemplateColumns: "repeat(3, 1fr)" }}>
          {(
            [
              { id: "any", label: "Any" },
              { id: "preset", label: "Preset" },
              { id: "custom", label: "Custom" },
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
            <span>Era preset</span>
            <MeStepper
              value={resolved.presetName ?? presets[0]!.name}
              prevLabel="Previous era preset"
              nextLabel="Next era preset"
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

      {mode === "custom" ? (
        <>
          <div className="me-row">
            <span>Faction A</span>
            <MeStepper
              value={activeFactions.a.name}
              color={colorA}
              prevLabel="Previous Faction A"
              nextLabel="Next Faction A"
              onPrev={() => stepFaction("a", -1)}
              onNext={() => stepFaction("a", 1)}
            />
          </div>
          <div className="me-row">
            <span>Faction B</span>
            <MeStepper
              value={activeFactions.b.name}
              color={colorB}
              prevLabel="Previous Faction B"
              nextLabel="Next Faction B"
              onPrev={() => stepFaction("b", -1)}
              onNext={() => stepFaction("b", 1)}
            />
          </div>
        </>
      ) : null}
    </>
  );
}
