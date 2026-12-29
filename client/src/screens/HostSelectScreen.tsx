// Saved-campaign list. Modes: coop or pvp (Host), singleplayer (Play), manage (home card: select and delete only).
import { useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { PLAY_LABELS, type Play } from "@shared/game/play.js";
import { SessionCatalog } from "../app/SessionCatalog";
import {
  getPlayerDisplayName,
  listSavedCampaigns,
  listSaves,
  type SavedCampaign,
} from "../campaigns";
import { useModCatalogs } from "../mods/catalog/ModCatalogStore.js";
import { usePickedCollectionId } from "../mods/catalog/PickedCollection.js";
import { useIsCosmeticMod } from "../mods/container/hooks.js";
import { catalogForMods } from "../mods/settings/CatalogPicker.js";
import type { ServerModEntry } from "../mods/types.js";
import { ConfirmDialog } from "../ui/BfDialog";
import { UserRoundIcon } from "../ui/icons";
import { useCardTransit } from "../ui/CardBurst";
import { playClickSound, playHoverSound } from "../ui/sounds";
import "../ui/menuMotion.css";
import "./HostSelectScreen.css";

export type HostSelectMode = Play | "manage";

type HostSelectScreenProps = {
  mode?: HostSelectMode;
  onBack: () => void;
  /** Host or Play the selected save. Not used in manage mode. */
  onHost?: (save: SavedCampaign) => void;
};

// Saved-campaign list. Click selects one save and it stays selected; checkboxes pick several saves to delete together.
export function HostSelectScreen({ mode = "pvp", onBack, onHost }: HostSelectScreenProps) {
  const sp = mode === "singleplayer";
  const manage = mode === "manage";
  const { backThen } = useCardTransit();
  const [version, setVersion] = useState(0);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const [fades, setFades] = useState(false);
  void version;
  const saves = mode === "manage" ? listSavedCampaigns() : listSaves(mode);
  const [selection, setSelection] = useState<Selection>(() => singleSelection(saves[0]?.id));
  const selected = saves.find((save) => save.id === selection.anchor);
  const deleteTargets = saves.filter((save) => selection.ids.has(save.id));
  const single = deleteTargets.length === 1 ? selected : undefined;

  // Fades the list only when rows run down into the back button.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (!el) return;
    setFades(el.scrollHeight > el.clientHeight + 1);
  }, [saves.length]);

  // Removes the target saves after the confirm dialog.
  function deleteTargetsNow() {
    for (const save of deleteTargets) SessionCatalog.instance.remove(save.id);
    setDeleteOpen(false);
    setSelection(singleSelection(saves.find((save) => !deleteTargets.includes(save))?.id));
    setVersion((v) => v + 1);
  }

  // Click selects one save; Shift-click selects the range from the last click; Ctrl-click toggles one save.
  function clickRow(id: string, event: ReactMouseEvent) {
    const ids = saves.map((save) => save.id);
    setSelection((prev) => {
      if (event.shiftKey && prev.anchor) return { anchor: prev.anchor, ids: rangeBetween(ids, prev.anchor, id) };
      if (event.ctrlKey || event.metaKey) {
        const next = new Set(prev.ids);
        if (next.has(id)) next.delete(id);
        else next.add(id);
        return { anchor: next.has(id) ? id : ([...next].pop() ?? null), ids: next };
      }
      return singleSelection(id);
    });
  }

  return (
    <div className={`hs-frame${deleteOpen ? " hs-frame--modal" : ""}`} data-card-root="">
      <div className="menu-chrome">
      <div className="hs-prof">
        <span className="hs-av" aria-hidden="true">
          <UserRoundIcon size={20} />
        </span>
        <span className="hs-nm">{getPlayerDisplayName()}</span>
      </div>
      <div className="hs-crumb">
        Galactic Conquest
        <i>/</i>
        {manage ? (
          <b>Saved campaigns</b>
        ) : (
          <>
            Play
            <i>/</i>
            {sp ? "Singleplayer" : "Multiplayer"}
            <i>/</i>
            {sp ? null : (
              <>
                {PLAY_LABELS[mode]}
                <i>/</i>
              </>
            )}
            <b>{sp ? "Resume" : "Existing"}</b>
          </>
        )}
      </div>

      <div ref={listRef} className={`hs-list${fades ? " is-fade" : ""}`}>
        {saves.map((save, index) => {
          const on = selection.ids.has(save.id);
          return (
            <button
              key={save.id}
              type="button"
              className={`hs-row menu-enter-fade${on ? " is-on" : ""}`}
              style={{ animationDelay: `${60 + index * 70}ms` }}
              aria-pressed={on}
              onMouseEnter={playHoverSound}
              onClick={(event) => {
                playClickSound("soft");
                clickRow(save.id, event);
              }}
            >
              <span className="hs-row-name">{save.name}</span>
              <span className="hs-row-mode">{PLAY_LABELS[save.play]}</span>
            </button>
          );
        })}
      </div>

      <div className="menu-enter-fade" style={{ animationDelay: "120ms" }}>
        <HostSelectDetail save={selected} />
      </div>

      <div className="hs-acts">
        <button
          type="button"
          className="hs-btn"
          onMouseEnter={playHoverSound}
          onClick={() => {
            backThen(onBack);
          }}
        >
          Back
        </button>
        {deleteTargets.length > 0 ? (
          <button
            type="button"
            className="hs-btn"
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              setDeleteOpen(true);
            }}
          >
            Delete{deleteTargets.length > 1 ? ` (${deleteTargets.length})` : ""}
          </button>
        ) : null}
        {!manage ? (
          <button
            type="button"
            className="hs-btn"
            disabled={!single}
            onMouseEnter={playHoverSound}
            onClick={() => {
              if (!single || !onHost) return;
              playClickSound("soft");
              onHost(single);
            }}
          >
            {sp ? "Play" : "Host"}
          </button>
        ) : null}
      </div>
      </div>
      {deleteOpen && deleteTargets.length > 0 ? (
        <ConfirmDialog
          aur="Delete campaign"
          title={deleteTargets.length > 1 ? `Delete ${deleteTargets.length} campaigns?` : "Delete campaign?"}
          confirm="Delete"
          kind="bad"
          onCancel={() => setDeleteOpen(false)}
          onConfirm={deleteTargetsNow}
        />
      ) : null}
    </div>
  );
}

/** Selected save ids, and the last clicked one (the detail panel and the Shift-click range start). */
type Selection = { anchor: string | null; ids: ReadonlySet<string> };

// A selection holding just `id`, or nothing when there is no save.
function singleSelection(id: string | undefined): Selection {
  return id ? { anchor: id, ids: new Set([id]) } : { anchor: null, ids: new Set() };
}

// Every id from `from` to `to` in list order, both ends included.
function rangeBetween(ids: readonly string[], from: string, to: string): ReadonlySet<string> {
  const a = ids.indexOf(from);
  const b = ids.indexOf(to);
  if (a < 0 || b < 0) return new Set([to]);
  return new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1));
}

// Right-hand detail for the selected save.
function HostSelectDetail({ save }: { save: SavedCampaign | undefined }) {
  const collection = useCollectionLabel(save?.mods);
  if (!save) {
    return (
      <div className="hs-detail">
        <div className="hs-aur">Saved campaigns</div>
        <h1 className="hs-title">No saved campaigns</h1>
        <p>Start a new campaign first. Finished and active lobbies appear here.</p>
      </div>
    );
  }

  return (
    <div className="hs-detail">
      <div className="hs-aur">{save.name}</div>
      <h1 className="hs-title">{save.name}</h1>
      <div className="hs-kvs">
        <div className="hs-kv">
          <span>Mode</span>
          <b>{PLAY_LABELS[save.play]}</b>
        </div>
        <div className="hs-kv">
          <span>Matchup</span>
          <b>{save.matchup}</b>
        </div>
        <div className="hs-kv">
          <span>Galaxy</span>
          <b>{save.galaxy}</b>
        </div>
        {collection ? (
          <div className="hs-kv">
            <span>Collection</span>
            <b>{collection}</b>
          </div>
        ) : null}
      </div>
    </div>
  );
}

// The collection a save's mods came from: its name, No mods, or a custom list; undefined when the save kept no mods.
function useCollectionLabel(mods: readonly ServerModEntry[] | undefined): string | undefined {
  const catalogs = useModCatalogs();
  const pickedId = usePickedCollectionId();
  const isCosmetic = useIsCosmeticMod();
  if (!mods) return undefined;
  if (mods.length === 0) return "No mods";
  return catalogForMods(catalogs, mods, pickedId, isCosmetic)?.name ?? `Custom list (${mods.length} ${mods.length === 1 ? "mod" : "mods"})`;
}
