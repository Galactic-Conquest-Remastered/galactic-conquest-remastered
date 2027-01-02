// Filter-based Battlefront II match picker: removes ineligible planets from the grid with smooth enter/exit transitions.
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { MapCatalog } from "@shared/galaxy/mapCatalog.js";
import type { PlanetLook } from "@shared/galaxy/schema.js";
import { BfButton, BfDialog, useDialogClose } from "../../ui/BfDialog";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import {
  BATTLE_MODE_CATEGORIES,
  listRankedMapsForLook,
  type BattleModeCategoryId,
  type RankedMapOption,
} from "./biomeMap";

/** One concrete map + game mode pick. */
export type BattlePair = { map: string; gamemode: string };

type BattlePickerModalProps = {
  title: string;
  look: PlanetLook;
  /** Starting selection; a missing gamemode opens on the All category with only the planet picked. */
  current: { map: string; gamemode?: string | null } | null;
  /** True when the slot can hold a weighted list, so shift-click may pick several modes on one planet. */
  multi?: boolean;
  /** Limits the offered maps and modes; omitted offers every one. */
  allows?: (map: string, gamemode: string) => boolean;
  /** Called with one pair per picked mode, in pick order. */
  onSelect: (pairs: BattlePair[]) => void;
  onClose: () => void;
};

type AnimatedMapTile = RankedMapOption & { exiting: boolean };

// Finds which mode category owns a concrete gamemode name.
function categoryForMode(gamemode: string | null): BattleModeCategoryId {
  if (!gamemode) return "all";
  for (const cat of BATTLE_MODE_CATEGORIES) {
    if (cat.id !== "all" && cat.modes.includes(gamemode)) return cat.id;
  }
  return "all";
}

// Opens a clean BF2 filter dialog where mode filters drop ineligible planets with an exit animation instead of graying them out.
export function BattlePickerModal({
  title,
  look,
  current,
  multi = false,
  allows,
  onSelect,
  onClose,
}: BattlePickerModalProps) {
  const [closing, dismiss] = useDialogClose(onClose);
  const [category, setCategory] = useState<BattleModeCategoryId>(() =>
    categoryForMode(current?.gamemode ?? null),
  );
  // Picked modes in pick order; shift-click adds or drops one when `multi` is set.
  const [selectedModes, setSelectedModes] = useState<string[]>(() => (current?.gamemode ? [current.gamemode] : []));
  const [selectedMap, setSelectedMap] = useState<string | null>(current?.map ?? null);

  // Ranked maps for this world type, keeping only the modes `allows` accepts and the maps that still have one.
  const rankedMaps = useMemo(() => {
    const all = listRankedMapsForLook(look);
    if (!allows) return all;
    return all
      .map((entry) => ({
        ...entry,
        supportedModes: new Set([...entry.supportedModes].filter((mode) => allows(entry.map, mode))),
      }))
      .filter((entry) => entry.supportedModes.size > 0);
  }, [look, allows]);
  const mapByName = useMemo(() => new Map(rankedMaps.map((m) => [m.map, m])), [rankedMaps]);
  const activeMapEntry = selectedMap ? (mapByName.get(selectedMap) ?? null) : null;
  const activeCategory =
    BATTLE_MODE_CATEGORIES.find((c) => c.id === category) ?? BATTLE_MODE_CATEGORIES[0]!;

  // Checks if a concrete mode is supported by the currently selected planet (if any).
  function isModeSupported(mode: string): boolean {
    if (!activeMapEntry) return true;
    return activeMapEntry.supportedModes.has(mode);
  }

  // Checks if a category has at least one mode supported by the selected planet (if any).
  function isCategorySupported(catId: BattleModeCategoryId): boolean {
    if (!activeMapEntry || catId === "all") return true;
    const cat = BATTLE_MODE_CATEGORIES.find((c) => c.id === catId);
    return cat ? cat.modes.some((m) => activeMapEntry.supportedModes.has(m)) : true;
  }

  // Computes planets that support every picked mode, or any mode of the active category when none is picked.
  const eligibleMaps = useMemo(() => {
    return rankedMaps.filter((entry) => {
      if (selectedModes.length > 0) return selectedModes.every((m) => entry.supportedModes.has(m));
      if (category !== "all") {
        return activeCategory.modes.some((m) => entry.supportedModes.has(m));
      }
      return true;
    });
  }, [activeCategory, category, rankedMaps, selectedModes]);

  // Tracks visible map tiles so newly ineligible planets animate out cleanly before unmounting.
  const [tiles, setTiles] = useState<AnimatedMapTile[]>(() =>
    eligibleMaps.map((entry) => ({ ...entry, exiting: false })),
  );
  const pruneTimer = useRef<number | null>(null);

  useEffect(() => {
    if (pruneTimer.current !== null) {
      window.clearTimeout(pruneTimer.current);
      pruneTimer.current = null;
    }
    const nextNames = new Set(eligibleMaps.map((m) => m.map));
    setTiles((prev) => {
      const prevExiting = prev.filter((item) => !nextNames.has(item.map));
      if (prevExiting.length === 0) {
        return eligibleMaps.map((entry) => ({ ...entry, exiting: false }));
      }
      const combined: AnimatedMapTile[] = eligibleMaps.map((entry) => ({
        ...entry,
        exiting: false,
      }));
      for (const gone of prevExiting) {
        combined.push({ ...gone, exiting: true });
      }
      const order = new Map(rankedMaps.map((m, i) => [m.map, i]));
      combined.sort((a, b) => (order.get(a.map) ?? 999) - (order.get(b.map) ?? 999));
      return combined;
    });
    pruneTimer.current = window.setTimeout(() => {
      setTiles(eligibleMaps.map((entry) => ({ ...entry, exiting: false })));
      pruneTimer.current = null;
    }, 170);
    return () => {
      if (pruneTimer.current !== null) {
        window.clearTimeout(pruneTimer.current);
        pruneTimer.current = null;
      }
    };
  }, [eligibleMaps, rankedMaps]);

  function handleSelectCategory(nextCat: BattleModeCategoryId) {
    playClickSound("soft");
    setCategory(nextCat);
    const cat = BATTLE_MODE_CATEGORIES.find((c) => c.id === nextCat) ?? BATTLE_MODE_CATEGORIES[0]!;
    if (selectedModes.length === 0) return;
    const kept = selectedModes.filter((m) => cat.modes.includes(m));
    if (kept.length > 0) {
      setSelectedModes(kept);
      return;
    }
    const validInCat = cat.modes.filter((m) => isModeSupported(m));
    setSelectedModes(validInCat.length === 1 ? [validInCat[0]!] : []);
  }

  // Plain click picks one mode (or clears it); shift-click adds or drops a mode when the slot allows several.
  function handleSelectMode(mode: string, additive: boolean) {
    playClickSound("soft");
    let next: string[];
    if (multi && additive) {
      next = selectedModes.includes(mode) ? selectedModes.filter((m) => m !== mode) : [...selectedModes, mode];
    } else {
      next = selectedModes.length === 1 && selectedModes[0] === mode ? [] : [mode];
    }
    setSelectedModes(next);
    if (selectedMap && !next.every((m) => MapCatalog.instance.resolve(selectedMap, m))) {
      setSelectedMap(null);
    }
  }

  // Stops shift-click from selecting text across the dialog.
  function blockShiftSelect(e: MouseEvent) {
    if (e.shiftKey) e.preventDefault();
  }

  function handleSelectMap(mapName: string) {
    playClickSound("soft");
    if (selectedMap === mapName) {
      setSelectedMap(null);
      return;
    }
    setSelectedMap(mapName);
    const entry = mapByName.get(mapName);
    if (!entry) return;
    const kept = selectedModes.filter((m) => entry.supportedModes.has(m));
    if (kept.length > 0) {
      if (kept.length !== selectedModes.length) setSelectedModes(kept);
    } else if (selectedModes.length > 0) {
      const validInCat = activeCategory.modes.filter((m) => entry.supportedModes.has(m));
      if (validInCat.length > 0) {
        setSelectedModes([validInCat[0]!]);
      } else {
        const firstAny = [...entry.supportedModes][0] ?? null;
        setSelectedModes(firstAny ? [firstAny] : []);
        setCategory(categoryForMode(firstAny));
      }
    } else {
      const validInCat = activeCategory.modes.filter((m) => entry.supportedModes.has(m));
      if (validInCat.length === 1) setSelectedModes([validInCat[0]!]);
    }
  }

  const resolvedPairs = selectedMap ? selectedModes.map((m) => MapCatalog.instance.resolve(selectedMap, m)) : [];
  const canConfirm = resolvedPairs.length > 0 && resolvedPairs.every(Boolean);
  const confirmedPairs: BattlePair[] = canConfirm
    ? resolvedPairs.map((r) => ({ map: r!.mapName, gamemode: r!.modeName }))
    : [];
  const modeSummary =
    selectedModes.length === 0
      ? "Any mode"
      : selectedModes.length <= 2
        ? selectedModes.join(", ")
        : `${selectedModes.length} modes`;

  return (
    <BfDialog
      aur="SECTOR COMBAT LINK"
      title={title}
      size="wide"
      closing={closing}
      onCancel={dismiss}
    >
      <div className="me-bp-wrap">
        <div className="me-bp-sec">
          <div className="me-bp-sec-head">
            <span>Category</span>
            {selectedModes.length > 0 || selectedMap || category !== "all" ? (
              <button
                type="button"
                className="me-bp-reset"
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  setCategory("all");
                  setSelectedModes([]);
                  setSelectedMap(null);
                }}
              >
                Reset filters
              </button>
            ) : null}
          </div>
          <div className="me-bp-cats">
            {BATTLE_MODE_CATEGORIES.map((cat) => {
              const supported = isCategorySupported(cat.id);
              return (
                <button
                  key={cat.id}
                  type="button"
                  disabled={!supported}
                  className={`me-bp-pill${category === cat.id ? " is-on" : ""}`}
                  onMouseEnter={supported ? playHoverSound : undefined}
                  onClick={() => handleSelectCategory(cat.id)}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="me-bp-sec">
          <div className="me-bp-sec-head">
            <span>
              Game mode
              {multi ? <i className="me-bp-hint">Shift-click to pick several</i> : null}
            </span>
            <em>{modeSummary}</em>
          </div>
          <div className="me-bp-modes">
            {activeCategory.modes.map((mode) => {
              const supported = isModeSupported(mode);
              const active = selectedModes.includes(mode);
              return (
                <button
                  key={mode}
                  type="button"
                  disabled={!supported}
                  className={`me-bp-chip${active ? " is-on" : ""}`}
                  onMouseEnter={supported ? playHoverSound : undefined}
                  onMouseDown={blockShiftSelect}
                  onClick={(e) => handleSelectMode(mode, e.shiftKey)}
                >
                  {mode}
                </button>
              );
            })}
          </div>
        </div>

        <div className="me-bp-sec me-bp-sec--last">
          <div className="me-bp-sec-head">
            <span>Planet</span>
            <em>{selectedMap ?? `${eligibleMaps.length} eligible`}</em>
          </div>
          <div className="me-bp-maps">
            {tiles.map((entry) => {
              const active = selectedMap === entry.map;
              return (
                <button
                  key={entry.map}
                  type="button"
                  disabled={entry.exiting}
                  className={`me-bp-tile${active ? " is-on" : ""}${entry.recommended ? " is-rec" : ""}${entry.exiting ? " is-exiting" : ""}`}
                  onMouseEnter={!entry.exiting ? playHoverSound : undefined}
                  onClick={() => handleSelectMap(entry.map)}
                >
                  <span>{entry.map}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="me-bp-foot">
          <div className="me-bp-summary">
            {canConfirm ? (
              <>
                <b>{confirmedPairs[0]!.map}</b>
                <span>{confirmedPairs.map((p) => p.gamemode).join(", ")}</span>
              </>
            ) : (
              <em>
                {selectedMap
                  ? `Select a game mode for ${selectedMap}`
                  : selectedModes.length > 0
                    ? `Select a planet for ${selectedModes.join(", ")}`
                    : "Select a game mode and planet"}
              </em>
            )}
          </div>
          <div className="bf-dlg-acts">
            <BfButton onClick={dismiss}>Cancel</BfButton>
            <BfButton
              kind="hot"
              disabled={!canConfirm}
              onClick={() => {
                if (!canConfirm) return;
                onSelect(confirmedPairs);
                dismiss();
              }}
            >
              Confirm
            </BfButton>
          </div>
        </div>
      </div>
    </BfDialog>
  );
}
