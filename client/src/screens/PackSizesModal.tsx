// Pack sizes modal: Players tab with the formula that sets how many spawns one shop purchase adds (with a player-count
// preview), Bots tab with the flat bot packs.
import { useState } from "react";
import type { GameplayConfig } from "@shared/game/settings.js";
import { PackScaling } from "@shared/gameplay/packScaling.js";
import {
  DEFAULT_PACK_SCALING,
  MAX_PACK,
  MAX_PACK_PER_PLAYER,
  type PackFormula,
} from "@shared/gameplay/schema.js";
import { playClickSound, playHoverSound } from "../ui/sounds.js";
import { BfButton, BfDialog, useDialogClose } from "../ui/BfDialog.js";
import { NumberField, Slider } from "./CampaignSettingsScreen.js";
import "./StartingKitModal.css";
import "./PackSizesModal.css";

const MAX_PLAYERS_PER_SIDE = 32;

type Category = "reinforcements" | "vehicles";

const CATEGORIES: readonly { id: Category; label: string }[] = [
  { id: "reinforcements", label: "Reinforcements" },
  { id: "vehicles", label: "Vehicles" },
];

type Page = "players" | "bots";

const PAGES: readonly { id: Page; label: string }[] = [
  { id: "players", label: "Players" },
  { id: "bots", label: "Bots" },
];

export type PackSizesModalProps = {
  gp: GameplayConfig;
  maxPlayers: number;
  onApplyGameplay: (patch: Record<string, unknown>) => void;
  onClose: () => void;
};

// Keeps a value inside [lo, hi] and at two decimals.
function clampTo(value: number, lo: number, hi: number): number {
  return Math.round(Math.min(hi, Math.max(lo, value)) * 100) / 100;
}

// A number without trailing zeros, at most two decimals.
function show(value: number): string {
  return String(Math.round(value * 100) / 100);
}

// Modal editor for the pack-size formula of reinforcements and vehicles, and the flat bot packs.
export function PackSizesModal({ gp, maxPlayers, onApplyGameplay, onClose }: PackSizesModalProps) {
  const [closing, dismiss] = useDialogClose(onClose);
  const fullPerSide = Math.min(MAX_PLAYERS_PER_SIDE, Math.ceil(maxPlayers / 2));
  const [tryPlayers, setTryPlayers] = useState(fullPerSide);
  const [page, setPage] = useState<Page>("players");
  const scaling = PackScaling.instance;

  // Changes one field of one category's formula.
  function setField(category: Category, field: keyof PackFormula, value: number) {
    const hi = field === "base" ? MAX_PACK : MAX_PACK_PER_PLAYER;
    onApplyGameplay({ packScaling: { [category]: { [field]: clampTo(value, 0, hi) } } });
  }

  // Sets one category's flat bot pack.
  function setBotPack(category: Category, value: number) {
    onApplyGameplay({ packScaling: { bots: { [category]: Math.round(clampTo(value, 1, MAX_PACK)) } } });
  }

  return (
    <BfDialog aur="Pack sizes" title="Pack sizes" size="wide" closing={closing} onCancel={dismiss}>
      <div className="skm-factions" role="tablist" aria-label="Pack sizes for">
        {PAGES.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={page === id}
            className={`skm-faction${page === id ? " is-on" : ""}`}
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              setPage(id);
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {page === "bots" ? (
        <div className="pk-grid pk-grid--bots menu-enter-fade" role="table" aria-label="Bot pack sizes">
          {CATEGORIES.map(({ id, label }) => (
            <div className="pk-row" role="row" key={id}>
              <span>{label}</span>
              <Slider min={1} max={MAX_PACK} value={gp.packScaling.bots[id]} onChange={(v) => setBotPack(id, v)} />
            </div>
          ))}
        </div>
      ) : (
      <div className="menu-enter-fade">
      <div className="pk-how">
        <p>
          Each shop purchase adds a <b>pack</b> of spawns, not one. Bigger lobbies get bigger packs.
        </p>
        <p>
          <b>Players per side</b> is both sides' human players added up and halved, rounded up. Bots never count.
        </p>
        <p>Heroes and permanent unlocks always add 1.</p>
      </div>

      <div className="pk-formula" aria-label="Pack size formula">
        <span>Pack size</span>
        <i>=</i>
        <span>Base</span>
        <i>+</i>
        <span>Per player</span>
        <i>×</i>
        <span>Players per side</span>
      </div>
      <div className="pk-round">Rounded to the nearest whole spawn, never below 1 or above {MAX_PACK}.</div>

      <div className="pk-grid" role="table" aria-label="Pack size formula values">
        <div className="pk-row pk-head" role="row">
          <span>Category</span>
          <span>Base</span>
          <span>Per player</span>
        </div>
        {CATEGORIES.map(({ id, label }) => (
          <div className="pk-row" role="row" key={id}>
            <span>{label}</span>
            <NumberField value={gp.packScaling[id].base} onCommit={(v) => setField(id, "base", v)} />
            <NumberField value={gp.packScaling[id].perPlayer} onCommit={(v) => setField(id, "perPlayer", v)} />
          </div>
        ))}
      </div>

      <div className="pk-try">
        <div className="pk-try-in">
          <span>Try a lobby size</span>
          <NumberField
            value={tryPlayers}
            onCommit={(v) => setTryPlayers(Math.round(clampTo(v, 1, MAX_PLAYERS_PER_SIDE)))}
          />
          <small>players per side (full lobby: {fullPerSide})</small>
        </div>
        {CATEGORIES.map(({ id, label }) => {
          const formula = gp.packScaling[id];
          const raw = scaling.rawSize(formula, tryPlayers);
          return (
            <div className="pk-try-out" key={id}>
              <span>{label}</span>
              <em>
                {show(formula.base)} + {show(formula.perPlayer)} × {tryPlayers} = {show(raw)}
              </em>
              <b>{scaling.sizeFor(formula, tryPlayers)} per buy</b>
            </div>
          );
        })}
      </div>
      </div>
      )}

      <div className="bf-dlg-acts">
        <BfButton
          onClick={() =>
            onApplyGameplay({
              packScaling: {
                reinforcements: { ...DEFAULT_PACK_SCALING.reinforcements },
                vehicles: { ...DEFAULT_PACK_SCALING.vehicles },
                bots: { ...DEFAULT_PACK_SCALING.bots },
              },
            })
          }
        >
          Reset
        </BfButton>
        <BfButton onClick={dismiss}>Done</BfButton>
      </div>
    </BfDialog>
  );
}
