// Full-screen 3D galaxy editor: top summary, right context menu / galaxy settings, bottom-right settings & + buttons, Exit/Save footer.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDraftHistory } from "./useDraftHistory";
import { createPortal } from "react-dom";
import type { GalaxySide } from "@shared/galaxy/schema.js";
import { ShippedCatalog } from "../../app/ShippedCatalog";
import { StageViewport } from "../../StageViewport";
import type { EditorBox, GalaxyEditorTool } from "../../galaxy/EditorLayer";
import { GalaxyScene } from "../../galaxy/GalaxyScene";
import { MAP_SPREAD } from "../../galaxy/model/presentation.js";
import type { GalaxyViewState } from "../../galaxy/model/types.js";
import { BfButton, BfDialog, PauseDialog, useDialogClose } from "../../ui/BfDialog";
import { FlagIcon, GearIcon, PlusIcon } from "../../ui/icons";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import "../LobbyScreen.css";
import { AddWorldPanel, BLANK_WORLD } from "./AddWorldPanel";
import { FALLBACK_ERAS, eraAllows, eraOfMatchup } from "./eraLockCompat";
import type { Era } from "@shared/galaxy/schema.js";
import { BattlePickerModal } from "./BattlePickerModal";
import {
  addBattleOption,
  battleOptionsList,
  clearMatchupOverride,
  clearPlanetMatchupOverride,
  matchKey,
  moveEraFallbacks,
  setEraFallback,
  draftFromDefinition,
  draftToGalaxyViewState,
  findExistingCapitalForSide,
  nonOverlappingCoords,
  normalizeProbabilitiesToOne,
  optionsToBattleSpec,
  planetFromPreset,
  primaryBattlePair,
  removeDraftPlanet,
  resolveMatchupKeyDescriptor,
  serializeGalaxyObject,
  setDraftFleetStart,
  setPlanetCapital,
  setPlanetOwner,
  setPlanetsOwner,
  setPlanetWaypoint,
  swapSideOwnership,
  toggleDraftLane,
  validateGalaxyDraft,
  type EditorGalaxyDraft,
  type EditorPlanet,
} from "./galaxyDraft";
import { GalaxySettingsDialog } from "./GalaxySettingsDialog";
import "./MapEditor.css";
import { OwnershipPanel, type PaintOwner } from "./OwnershipPanel";
import { PlanetInspector } from "./PlanetInspector";
import { SettingsScreen } from "../SettingsScreen";
import type { PlanetPreset } from "./planetPresets";

type BattleTarget =
  | { kind: "planet"; id: string; slotIndex: number | "add" }
  | { kind: "eraFallback"; id: string; slotIndex: number; era: Era }
  | { kind: "space" }
  | { kind: "fallback" }
  | null;

// Reuses unchanged planet views so dragging one world does not rebuild the others.
function useStableView(draft: EditorGalaxyDraft, matchupKey: string): GalaxyViewState {
  const prev = useRef<GalaxyViewState | null>(null);
  return useMemo(() => {
    const next = draftToGalaxyViewState(draft, matchupKey);
    const old = prev.current ? new Map(prev.current.planets.map((p) => [p.id, p])) : null;
    const planets = next.planets.map((p) => {
      const was = old?.get(p.id);
      return was && JSON.stringify(was) === JSON.stringify(p) ? was : p;
    });
    const view = { ...next, planets };
    prev.current = view;
    return view;
  }, [draft, matchupKey]);
}

type WorkspaceProps = {
  initial: EditorGalaxyDraft;
  /** Catalog id this draft was opened from; null for a galaxy not saved yet. */
  savedId: string | null;
  onExit: () => void;
  /** Called once the scene has every planet baked and painted; until then the workspace stays invisible. */
  onReady?: () => void;
};

// Hosts the 3D editor scene, right context/settings drawer, bottom-right Settings & + buttons, and Exit/Save footer.
export function MapEditorWorkspace({ initial, savedId, onExit, onReady }: WorkspaceProps) {
  // Catalog entry this session writes to; a changed galaxy id moves the entry instead of leaving a copy behind.
  const savedIdRef = useRef(savedId);
  const { draft, setDraft, undo, redo, canUndo, canRedo } = useDraftHistory(initial);
  const [matchupKey, setMatchupKey] = useState("any");
  // The preset whose fallbacks the Match tab shows. Picking a map preset moves it; picking it leaves the map alone.
  const [fallbackEra, setFallbackEra] = useState<Era>("ot");
  useEffect(() => {
    const era = eraOfMatchup(matchupKey);
    if (era) setFallbackEra(era);
  }, [matchupKey]);
  const matchup = useMemo(() => resolveMatchupKeyDescriptor(matchupKey), [matchupKey]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [tool, setTool] = useState<GalaxyEditorTool>("select");
  const [armed, setArmed] = useState<PlanetPreset>(BLANK_WORLD);
  const [linkFrom, setLinkFrom] = useState<string | null>(null);
  const [paintOwner, setPaintOwner] = useState<PaintOwner>("a");
  const [dragBox, setDragBox] = useState<EditorBox | null>(null);
  const [battle, setBattle] = useState<BattleTarget>(null);
  // Where the unsaved-changes warning was opened from, so that Stay goes back there; null while it is closed.
  const [leaveFrom, setLeaveFrom] = useState<"menu" | "editor" | null>(null);
  const leaveOpen = leaveFrom !== null;
  // Escape with nothing else to back out of opens the pause menu (Settings / Quit); its Settings covers the editor.
  const [pauseOpen, setPauseOpen] = useState(false);
  const [appSettingsOpen, setAppSettingsOpen] = useState(false);
  const [capitalError, setCapitalError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [closing, setClosing] = useState(false);
  const [toast, setToast] = useState<{ text: string; bad: boolean } | null>(null);
  const serialize = useCallback((d: EditorGalaxyDraft) => JSON.stringify(serializeGalaxyObject(d)), []);
  const baseline = useRef(serialize(initial));
  const [saved, setSaved] = useState(0);

  const view = useStableView(draft, matchupKey);
  const validation = useMemo(() => validateGalaxyDraft(draft), [draft]);
  const dirty = useMemo(() => {
    void saved;
    return serialize(draft) !== baseline.current;
  }, [draft, saved, serialize]);
  const selected = draft.planets.find((p) => p.id === selectedId) ?? null;

  const toolHint =
    tool === "add"
      ? `Click the map to place ${armed.name}.`
      : tool === "link"
        ? `Click another world to link or unlink with ${selected?.name ?? "selected world"}.`
        : tool === "paint"
          ? "Drag a box over the worlds to give them the chosen owner."
          : "Click a world to edit it. Drag a selected world to move it.";

  // Shows a short message above the footer.
  const say = useCallback((text: string, bad = false) => {
    setToast({ text, bad });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [toast]);

  // Plays the exit fade, then hands control back to the hub.
  const exit = useCallback(() => {
    setClosing(true);
    window.setTimeout(onExit, 240);
  }, [onExit]);

  // Exits immediately if nothing changed, or opens the warning modal if unsaved edits exist.
  const requestExit = useCallback(
    (from: "menu" | "editor") => {
      if (dirty) setLeaveFrom(from);
      else exit();
    },
    [dirty, exit],
  );

  // Edits one world in place.
  const updatePlanet = useCallback((id: string, patch: Partial<EditorPlanet>) => {
    setDraft((d) => ({ ...d, planets: d.planets.map((p) => (p.id === id ? { ...p, ...patch } : p)) }));
  }, []);

  // Removes a world, its lanes, and any fleet or capital pointing at it.
  const deletePlanet = useCallback((id: string) => {
    setDraft((d) => (d.planets.length <= 2 ? d : removeDraftPlanet(d, id)));
    setSelectedId((cur) => (cur === id ? null : cur));
    setLinkFrom((cur) => (cur === id ? null : cur));
    setTool("select");
  }, []);

  // Toggles the bottom-right + Add World mode.
  const toggleAddWorld = useCallback(() => {
    playClickSound("soft");
    setSettingsOpen(false);
    setLinkFrom(null);
    setTool((cur) => {
      if (cur === "add") return "select";
      setSelectedId(null);
      return "add";
    });
  }, []);

  // Toggles the bottom-right Ownership tool: box-select worlds and give them an owner.
  const toggleOwnership = useCallback(() => {
    playClickSound("soft");
    setSettingsOpen(false);
    setLinkFrom(null);
    setTool((cur) => {
      if (cur === "paint") return "select";
      setSelectedId(null);
      return "paint";
    });
  }, []);

  // Gives the worlds in a dragged box (or the one clicked) the chosen owner, as one undo step.
  const paintWorlds = useCallback(
    (ids: string[]) => {
      if (ids.length === 0) return;
      setDraft((d) => setPlanetsOwner(d, ids, paintOwner === "none" ? null : paintOwner, matchupKey));
    },
    [paintOwner, matchupKey, setDraft],
  );

  // Toggles the bottom-right Galaxy Settings side pane.
  const toggleSettings = useCallback(() => {
    playClickSound("soft");
    setLinkFrom(null);
    setTool("select");
    setSettingsOpen((cur) => !cur);
  }, []);

  // Toggles Link Lanes mode from the currently selected world's inspector panel.
  const toggleLinkFromSelected = useCallback(() => {
    if (!selectedId) return;
    if (tool === "link" && linkFrom === selectedId) {
      setTool("select");
      setLinkFrom(null);
    } else {
      setTool("link");
      setLinkFrom(selectedId);
    }
  }, [linkFrom, selectedId, tool]);

  // Routes a 3D scene click according to the active mode.
  const handlePick = useCallback(
    (id: string | null) => {
      if (tool === "paint") return;
      if (tool === "link" && linkFrom) {
        if (!id) {
          setTool("select");
          setLinkFrom(null);
        } else if (id !== linkFrom) {
          setDraft((d) => toggleDraftLane(d, linkFrom, id));
        }
        return;
      }
      if (tool === "add") {
        if (id) {
          setSettingsOpen(false);
          setTool("select");
          setSelectedId(id);
        }
        return;
      }
      if (id && settingsOpen) {
        setSettingsOpen(false);
      }
      setSelectedId(id);
      setLinkFrom(null);
    },
    [settingsOpen, tool, linkFrom],
  );

  // Assigns or clears a planet's capital role, showing an error modal if that faction already has another capital.
  const handleSetCapital = useCallback(
    (id: string, capital: GalaxySide | undefined) => {
      if (capital) {
        const existing = findExistingCapitalForSide(draft, capital, matchupKey, id);
        if (existing) {
          setCapitalError(
            `Faction ${capital.toUpperCase()} already has a capital (${existing.name}). Select ${existing.name} and set its capital to None first, then pick the new one.`,
          );
          return;
        }
      }
      setDraft((d) => setPlanetCapital(d, id, capital, matchupKey));
    },
    [draft, matchupKey],
  );

  // Moves the dragged world to the cursor and keeps it selected without moving the camera.
  const dragPlanet = useCallback((id: string, wx: number, wz: number) => {
    setSelectedId(id);
    setDraft((d) => {
      const spot = nonOverlappingCoords(wx / MAP_SPREAD, wz / MAP_SPREAD, d.planets, id);
      return { ...d, planets: d.planets.map((p) => (p.id === id ? { ...p, x: spot.x, z: spot.z } : p)) };
    });
  }, []);

  // Places the armed world where the map was clicked and selects it.
  const placeWorld = useCallback(
    (wx: number, wz: number) => {
      setDraft((d) => {
        const spot = nonOverlappingCoords(wx / MAP_SPREAD, wz / MAP_SPREAD, d.planets, "");
        const added = planetFromPreset(armed, spot.x, spot.z, d.planets);
        setSelectedId(added.id);
        return { ...d, planets: [...d.planets, added] };
      });
    },
    [armed],
  );

  useEffect(() => {
    // Delete removes the selection; Escape exits Settings/Link/Add, clears selection, or else opens the pause menu.
    function onKey(event: KeyboardEvent) {
      const tag = (event.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      // The pause menu and its Settings handle their own keys.
      if (pauseOpen || appSettingsOpen) return;
      // Ctrl/Cmd+Z undoes; Ctrl/Cmd+Shift+Z or Ctrl/Cmd+Y redoes. Not while a dialog is open.
      const mod = event.ctrlKey || event.metaKey;
      const key = event.key.toLowerCase();
      if (mod && !event.altKey && !battle && !leaveOpen && (key === "z" || key === "y")) {
        event.preventDefault();
        if (key === "y" || event.shiftKey) redo();
        else undo();
        return;
      }
      if (event.key === "Delete" && selectedId && !settingsOpen) deletePlanet(selectedId);
      if (event.key === "Escape") {
        // The editor owns Escape: App's root-menu Escape (quit prompt) must not also fire.
        event.stopPropagation();
        if (settingsOpen) setSettingsOpen(false);
        else if (tool !== "select") {
          setTool("select");
          setLinkFrom(null);
        } else if (selectedId) {
          setSelectedId(null);
        } else if (!battle && !leaveOpen && !capitalError) {
          setPauseOpen(true);
        }
      }
    }
    // On the document's bubble pass: after dialogs and dropdowns that take Escape first, before App's window listener.
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [settingsOpen, selectedId, tool, deletePlanet, undo, redo, battle, leaveOpen, capitalError, pauseOpen, appSettingsOpen]);

  // Saves a custom galaxy in place; a built-in is never changed, so its edit is saved as a new custom galaxy
  // that this session then keeps editing.
  const save = useCallback(async () => {
    if (!validation.valid) {
      say(validation.issues[0] ?? "Fix the galaxy first.", true);
      return;
    }
    const result = await ShippedCatalog.instance.importGalaxyJson(JSON.stringify(serializeGalaxyObject(draft)));
    if (!result.ok) {
      say(result.error, true);
      return;
    }
    const stored = result.galaxy;
    const next = stored.id === draft.id ? draft : { ...draft, id: stored.id, name: stored.name };
    if (next !== draft) setDraft(next);
    // The id was changed in galaxy settings: drop the old saved entry (built-ins are never removed).
    const previous = savedIdRef.current;
    if (previous && previous !== next.id) await ShippedCatalog.instance.deleteUserGalaxy(previous);
    savedIdRef.current = next.id;
    baseline.current = serialize(next);
    setSaved((n) => n + 1);
    say(next === draft ? "Saved" : `Saved as ${next.name}`);
  }, [draft, say, serialize, setDraft, validation]);

  // Downloads the draft as a .galaxy.json file.
  const exportFile = useCallback(() => {
    if (!validation.valid) {
      say(validation.issues[0] ?? "Fix the galaxy first.", true);
      return;
    }
    const blob = new Blob([JSON.stringify(serializeGalaxyObject(draft), null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${draft.id}.galaxy.json`;
    link.click();
    URL.revokeObjectURL(url);
    say("Exported");
  }, [draft, say, validation]);

  // Loads a .galaxy.json file into the editor and the catalog.
  const importFile = useCallback(
    async (file: File) => {
      const result = await ShippedCatalog.instance.importGalaxyJson(await file.text());
      if (!result.ok) {
        say(result.error, true);
        return;
      }
      const next = draftFromDefinition(result.galaxy.definition);
      savedIdRef.current = next.id;
      baseline.current = serialize(next);
      setDraft(next);
      setSelectedId(null);
      setLinkFrom(null);
      setTool("select");
      setSaved((n) => n + 1);
      say(`Imported ${result.galaxy.name}`);
    },
    [say, serialize],
  );

  const battleModalPlanet =
    battle?.kind === "planet" || battle?.kind === "eraFallback"
      ? (draft.planets.find((p) => p.id === battle.id) ?? null)
      : null;
  // The planet match an era fallback is being picked for, and the maps that era can play.
  const fallbackMatch =
    battle?.kind === "eraFallback" ? battleOptionsList(battleModalPlanet?.battle)[battle.slotIndex] : undefined;
  const pickingEra = battle?.kind === "eraFallback" ? battle.era : undefined;
  const fallbackMaps = useMemo(
    () => (pickingEra ? (map: string, mode: string) => eraAllows(pickingEra, map, mode) : undefined),
    [pickingEra],
  );
  const status = validation.valid
    ? "Ready"
    : !validation.hasSideA || !validation.hasSideB
      ? "Needs teams"
      : !validation.connected
        ? "Unlinked"
        : !validation.capitalsOk
          ? "Capitals"
          : !validation.allBattlesSet
            ? "Needs match"
            : !validation.minSeparationOk
              ? "Too close"
              : "Incomplete";

  const node = (
    <div className={`me-ws${closing ? " is-closing" : ready ? "" : " is-loading"}`}>
      <div className="me-ws-scene">
        <GalaxyScene
          active
          state={view}
          selectedId={selectedId}
          hoveredId={hoveredId}
          onSelect={handlePick}
          onHover={setHoveredId}
          onReady={() => {
            setReady(true);
            onReady?.();
          }}
          editor={{
            tool: settingsOpen ? "select" : tool,
            linkFromId: linkFrom,
            ghostRadius: armed.radius * draft.planetScale * 1.15,
            onGround: placeWorld,
            onDragPlanet: dragPlanet,
            onBoxChange: setDragBox,
            onBoxSelect: paintWorlds,
          }}
        />
        {dragBox ? (
          <div
            className="me-box-drag"
            style={{
              left: Math.min(dragBox.x0, dragBox.x1),
              top: Math.min(dragBox.y0, dragBox.y1),
              width: Math.abs(dragBox.x1 - dragBox.x0),
              height: Math.abs(dragBox.y1 - dragBox.y0),
            }}
          />
        ) : null}
      </div>

      <div className="me-ws-hud">
        <StageViewport>
          <div className={`me-hud${ready ? " is-in" : ""}`}>
            {/* Top-left galaxy summary card */}
            <div className="me-box me-title">
              <span>{draft.planets.length} worlds</span>
              <b>{draft.name || "Untitled galaxy"}</b>
              <em className={validation.valid ? "" : "is-bad"}>{status}</em>
            </div>
            {matchup.factions ? (
              <div className="me-box me-matchup">
                <b>
                  {matchup.factions.a.name} vs {matchup.factions.b.name}
                </b>
              </div>
            ) : null}

            {/* Right-hand context drawer: Add World, Galaxy Settings, or Selected World */}
            {tool === "add" ? (
              <AddWorldPanel
                armedId={armed.id}
                onArm={setArmed}
                onClose={() => setTool("select")}
              />
            ) : tool === "paint" && !settingsOpen ? (
              <OwnershipPanel
                matchupKey={matchupKey}
                onChangeMatchupKey={setMatchupKey}
                paintOwner={paintOwner}
                onPaintOwner={setPaintOwner}
                onSwap={() => {
                  setDraft((d) => swapSideOwnership(d, matchupKey));
                  say("Swapped Faction A and B");
                }}
                onClose={() => setTool("select")}
              />
            ) : settingsOpen ? (
              <GalaxySettingsDialog
                draft={draft}
                matchupKey={matchupKey}
                onChangeMatchupKey={setMatchupKey}
                onResetMatchup={(key) => setDraft((d) => clearMatchupOverride(d, key))}
                onChange={(patch) => setDraft((d) => ({ ...d, ...patch }))}
                onSetFleetStart={(side, id) => setDraft((d) => setDraftFleetStart(d, side, id, matchupKey))}
                onChooseSpace={() => setBattle({ kind: "space" })}
                onChooseFallback={() => setBattle({ kind: "fallback" })}
                onImport={(file) => void importFile(file)}
                onExport={exportFile}
                onClose={() => setSettingsOpen(false)}
              />
            ) : selected ? (
              <PlanetInspector
                draft={draft}
                planet={selected}
                matchupKey={matchupKey}
                onChangeMatchupKey={setMatchupKey}
                linking={tool === "link" && linkFrom === selected.id}
                onToggleLinking={toggleLinkFromSelected}
                onUpdate={updatePlanet}
                onSetOwner={(id, owner) => setDraft((d) => setPlanetOwner(d, id, owner, matchupKey))}
                onSetCapital={handleSetCapital}
                onResetPlanetOverride={(id) =>
                  setDraft((d) => clearPlanetMatchupOverride(d, id, matchupKey))
                }
                onSetFleetStart={(side: GalaxySide, id) =>
                  setDraft((d) => setDraftFleetStart(d, side, id, matchupKey))
                }
                onSetWaypoint={(id, waypoint) => setDraft((d) => setPlanetWaypoint(d, id, waypoint))}
                onEditBattleSlot={(id, slotIndex) => setBattle({ kind: "planet", id, slotIndex })}
                fallbackEra={fallbackEra}
                onPickFallbackEra={setFallbackEra}
                onEditEraFallback={(id, slotIndex, era) => setBattle({ kind: "eraFallback", id, slotIndex, era })}
                onClearEraFallback={(id, match, era) => setDraft((d) => setEraFallback(d, id, match, era, null))}
                onAddBattleSlot={(id) => setBattle({ kind: "planet", id, slotIndex: "add" })}
                onUnlink={(a, b) => setDraft((d) => toggleDraftLane(d, a, b))}
                onSelect={(id) => {
                  setSelectedId(id);
                  setLinkFrom((cur) => (tool === "link" && cur ? id : null));
                }}
                onDelete={deletePlanet}
              />
            ) : null}

            {/* Bottom-right Galaxy Settings & + Add World buttons */}
            <div className="me-fab-bar">
              <button
                type="button"
                className={`me-fab${settingsOpen ? " is-on" : ""}`}
                aria-label="Galaxy settings"
                title="Galaxy settings"
                onMouseEnter={playHoverSound}
                onClick={toggleSettings}
              >
                <GearIcon size={22} />
              </button>
              <button
                type="button"
                className={`me-fab${tool === "paint" ? " is-on" : ""}`}
                aria-label="Ownership"
                title="Ownership"
                onMouseEnter={playHoverSound}
                onClick={toggleOwnership}
              >
                <FlagIcon size={24} />
              </button>
              <button
                type="button"
                className={`me-fab${tool === "add" ? " is-on" : ""}`}
                aria-label="Add world"
                title="Add world"
                onMouseEnter={playHoverSound}
                onClick={toggleAddWorld}
              >
                <PlusIcon size={26} />
              </button>
            </div>

            {/* Bottom-left Exit & Save footer */}
            <div className="me-go">
              <button
                type="button"
                className="lb-btn"
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  requestExit("editor");
                }}
              >
                Exit
              </button>
              <button
                type="button"
                className="lb-btn"
                disabled={!dirty && validation.valid}
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  void save();
                }}
              >
                Save
              </button>
              <button
                type="button"
                className="lb-btn"
                disabled={!canUndo}
                title="Undo (Ctrl+Z)"
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  undo();
                }}
              >
                Undo
              </button>
              <button
                type="button"
                className="lb-btn"
                disabled={!canRedo}
                title="Redo (Ctrl+Shift+Z or Ctrl+Y)"
                onMouseEnter={playHoverSound}
                onClick={() => {
                  playClickSound("soft");
                  redo();
                }}
              >
                Redo
              </button>
            </div>

            {!settingsOpen ? (
              <div className={`me-hint${toast?.bad ? " is-bad" : ""}`}>
                {toast ? toast.text : toolHint}
              </div>
            ) : toast ? (
              <div className={`me-hint${toast.bad ? " is-bad" : ""}`}>{toast.text}</div>
            ) : null}
          </div>
        </StageViewport>
      </div>

      {battle ? (
        <BattlePickerModal
          title={
            battle.kind === "planet"
              ? `Battle on ${battleModalPlanet?.name ?? "world"}`
              : battle.kind === "space"
                ? "Space battle"
                : battle.kind === "eraFallback"
                  ? `${
                      resolveMatchupKeyDescriptor(FALLBACK_ERAS.find((row) => row.id === battle.era)!.matchupKey)
                        .presetName
                    } fallback`
                  : "Fallback battle"
          }
          look={battleModalPlanet?.look ?? "gas"}
          current={
            battle.kind === "planet"
              ? (() => {
                  const list = battleOptionsList(battleModalPlanet?.battle);
                  // A new match keeps the planet already in use but starts on All with no mode picked.
                  if (battle.slotIndex === "add") {
                    const primary = primaryBattlePair(battleModalPlanet?.battle);
                    return primary ? { map: primary.map } : null;
                  }
                  const slot = list[battle.slotIndex];
                  return slot ? { map: slot.map, gamemode: slot.gamemode } : primaryBattlePair(battleModalPlanet?.battle);
                })()
              : battle.kind === "space"
                ? primaryBattlePair(draft.spaceBattle)
                : battle.kind === "eraFallback"
                  ? ((fallbackMatch &&
                      battleModalPlanet?.eraFallbacks?.[matchKey(fallbackMatch.map, fallbackMatch.gamemode)]?.[
                        battle.era
                      ]) ??
                    null)
                  : (draft.fallbackBattle ?? null)
          }
          multi={battle.kind === "planet"}
          allows={fallbackMaps}
          onSelect={(pairs) => {
            const [pair, ...extra] = pairs;
            if (!pair) return;
            if (battle.kind === "planet") {
              const currentList = battleOptionsList(battleModalPlanet?.battle);
              let nextList: { map: string; gamemode: string; weight: number }[];
              if (battle.slotIndex === "add") {
                nextList = currentList;
                for (const added of pairs) nextList = addBattleOption(nextList, added);
              } else {
                const updated = currentList.map((o, idx) =>
                  idx === battle.slotIndex ? { ...o, map: pair.map, gamemode: pair.gamemode } : o,
                );
                // Deduplicate if another slot already had this exact map+gamemode pair.
                const seen = new Set<string>();
                const deduped = updated.filter((o) => {
                  const key = `${o.map.toLowerCase()}::${o.gamemode.toLowerCase()}`;
                  if (seen.has(key)) return false;
                  seen.add(key);
                  return true;
                });
                nextList = normalizeProbabilitiesToOne(deduped);
                // Extra shift-picked modes join the list as new options beside the edited slot.
                for (const added of extra) nextList = addBattleOption(nextList, added);
              }
              const edited = battle.slotIndex === "add" ? undefined : currentList[battle.slotIndex];
              updatePlanet(battle.id, {
                battle: optionsToBattleSpec(nextList),
                ...(edited ? { eraFallbacks: moveEraFallbacks(battleModalPlanet?.eraFallbacks, edited, pair) } : {}),
              });
            } else if (battle.kind === "eraFallback") {
              if (fallbackMatch) setDraft((d) => setEraFallback(d, battle.id, fallbackMatch, battle.era, pair));
            } else if (battle.kind === "space") {
              setDraft((d) => ({ ...d, spaceBattle: { kind: "fixed", ...pair } }));
            } else {
              setDraft((d) => ({ ...d, fallbackBattle: pair }));
            }
          }}
          onClose={() => setBattle(null)}
        />
      ) : null}

      {pauseOpen ? (
        <PauseDialog
          title="Map editor"
          onSettings={() => {
            setPauseOpen(false);
            setAppSettingsOpen(true);
          }}
          onQuit={() => {
            setPauseOpen(false);
            requestExit("menu");
          }}
          onCancel={() => setPauseOpen(false)}
        />
      ) : null}
      {appSettingsOpen ? (
        <SettingsScreen
          overlay
          crumbs={["Map editor"]}
          onBack={() => {
            setAppSettingsOpen(false);
            setPauseOpen(true);
          }}
        />
      ) : null}
      {leaveOpen ? (
        <LeaveDialog
          onStay={() => {
            setPauseOpen(leaveFrom === "menu");
            setLeaveFrom(null);
          }}
          onLeave={exit}
        />
      ) : null}
      {capitalError ? (
        <CapitalConflictDialog message={capitalError} onClose={() => setCapitalError(null)} />
      ) : null}
    </div>
  );

  return createPortal(node, document.body);
}

// Warns before exiting when changes have not been saved.
function LeaveDialog({ onStay, onLeave }: { onStay: () => void; onLeave: () => void }) {
  const [closing, dismiss] = useDialogClose(onStay);
  return (
    <BfDialog aur="UNSAVED CHANGES" title="Exit without saving?" size="narrow" closing={closing} onCancel={dismiss}>
      <div className="bf-dlg-acts">
        <BfButton kind="bad" onClick={onLeave}>
          Exit
        </BfButton>
        <BfButton onClick={dismiss}>Stay</BfButton>
      </div>
    </BfDialog>
  );
}

// Explains why a second capital cannot be assigned to a faction before clearing the existing one.
function CapitalConflictDialog({ message, onClose }: { message: string; onClose: () => void }) {
  const [closing, dismiss] = useDialogClose(onClose);
  return (
    <BfDialog aur="CAPITAL CONFLICT" title="Capital already assigned" size="narrow" closing={closing} onCancel={dismiss}>
      <p>{message}</p>
      <div className="bf-dlg-acts">
        <BfButton kind="hot" onClick={dismiss}>
          OK
        </BfButton>
      </div>
    </BfDialog>
  );
}
