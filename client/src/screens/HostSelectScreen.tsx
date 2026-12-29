// Saved-campaign list. Modes: coop or pvp (Host), singleplayer (Play), manage (home card: rename and delete only).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { PLAY_LABELS, type Play } from "@shared/game/play.js";
import { isCampaignNameTaken } from "../app/campaignName";
import { LocalSaves, type CampaignSaves } from "../app/LocalSaves";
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
import { ChevronRightIcon, UserRoundIcon } from "../ui/icons";
import { useCardTransit } from "../ui/CardBurst";
import { NameDialog } from "../ui/NameDialog";
import { SaveRow } from "../ui/SaveRow";
import { playClickSound, playHoverSound } from "../ui/sounds";
import "../ui/menuMotion.css";
import "./HostSelectScreen.css";

export type HostSelectMode = Play | "manage";

type HostSelectScreenProps = {
  mode?: HostSelectMode;
  onBack: () => void;
  /** Host or Play the selected campaign, going back to save `loadSave` first when one is picked. Not used in manage mode. */
  onHost?: (campaign: SavedCampaign, loadSave?: string) => void;
};

/** Stands for the autosave among the save ids; no real id holds an `@`. */
const AUTOSAVE = "@autosave";

/** Selected campaign ids, the last clicked one, and the save picked inside it (null for the campaign itself). */
type Selection = { anchor: string | null; ids: ReadonlySet<string>; save: string | null };

/** A campaign's saves as read from disk: still loading, unreadable, or the list (null when not on this PC). */
type Files = { error: string } | { files: CampaignSaves | null };

/** The dialog on screen. */
type Prompt = "delete" | "rename" | "load" | null;

// Saved-campaign list. A click selects a campaign and opens or closes its saves; Shift or Ctrl picks several to delete.
export function HostSelectScreen({ mode = "pvp", onBack, onHost }: HostSelectScreenProps) {
  const sp = mode === "singleplayer";
  const manage = mode === "manage";
  const { backThen } = useCardTransit();
  const [version, setVersion] = useState(0);
  const [prompt, setPrompt] = useState<Prompt>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const campaigns = mode === "manage" ? listSavedCampaigns() : listSaves(mode);
  const files = useCampaignFiles(campaigns.map((campaign) => campaign.id), version);
  const [selection, setSelection] = useState<Selection>(() => singleSelection(campaigns[0]?.id));
  const selected = campaigns.find((campaign) => campaign.id === selection.anchor);
  const targets = campaigns.filter((campaign) => selection.ids.has(campaign.id));
  const single = targets.length === 1 ? selected : undefined;
  const save = single && selection.save !== null ? savesOf(files[single.id]).find((row) => row.id === selection.save) : undefined;
  const onAutosave = selection.save === AUTOSAVE;
  const { listRef, innerRef, fades, onScroll, reveal } = useListFade();

  // Picks a campaign row. A plain click also opens or closes its saves.
  function clickCampaign(id: string, event: ReactMouseEvent) {
    setError(null);
    const ids = campaigns.map((campaign) => campaign.id);
    const extending = event.shiftKey || event.ctrlKey || event.metaKey;
    if (!extending) {
      setOpen((prev) => toggled(prev, id));
      setSelection(singleSelection(id));
      return;
    }
    setSelection((prev) => {
      if (event.shiftKey && prev.anchor) return { anchor: prev.anchor, ids: rangeBetween(ids, prev.anchor, id), save: null };
      const next = toggled(prev.ids, id);
      return { anchor: next.has(id) ? id : ([...next].pop() ?? null), ids: next, save: null };
    });
  }

  // Picks one save inside a campaign.
  function pickSave(campaign: string, saveId: string) {
    setError(null);
    setSelection({ anchor: campaign, ids: new Set([campaign]), save: saveId });
  }

  // Deletes the picked save, or every picked campaign with all its saves, after the confirm dialog.
  async function deleteNow() {
    setPrompt(null);
    if (single && save) {
      const deleted = await LocalSaves.instance.deleteSave(single.id, save.id);
      if (deleted.isErr) setError(deleted.error);
      setSelection(singleSelection(single.id));
    } else {
      for (const campaign of targets) {
        const deleted = await LocalSaves.instance.deleteCampaign(campaign.id);
        if (deleted.isErr) setError(deleted.error);
      }
      setSelection(singleSelection(campaigns.find((campaign) => !targets.includes(campaign))?.id));
    }
    setVersion((v) => v + 1);
  }

  // Renames the picked save, or the campaign itself.
  async function renameNow(name: string) {
    setPrompt(null);
    if (!single) return;
    const renamed = save
      ? await LocalSaves.instance.renameSave(single.id, save.id, name)
      : await LocalSaves.instance.renameCampaign(single.id, name);
    if (renamed.isErr) setError(renamed.error);
    setVersion((v) => v + 1);
  }

  // A campaign name must stay one of a kind, as when the campaign was created.
  function campaignNameProblem(name: string): string | null {
    const others = listSavedCampaigns().filter((campaign) => campaign.id !== single?.id);
    return isCampaignNameTaken(name, others.map((campaign) => campaign.name)) ? "Another campaign has that name." : null;
  }

  return (
    <div className={`hs-frame${prompt ? " hs-frame--modal" : ""}`} data-card-root="">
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

      <div ref={listRef} className={`hs-list${fades ? " is-fade" : ""}`} onScroll={onScroll}>
        <div ref={innerRef}>
          {campaigns.map((campaign, index) => {
            const on = selection.ids.has(campaign.id) && !(selection.anchor === campaign.id && selection.save !== null);
            const shown = open.has(campaign.id);
            return (
              <div
                key={campaign.id}
                className="hs-camp menu-enter-fade"
                style={{ animationDelay: `${60 + index * 70}ms` }}
              >
                <button
                  type="button"
                  className={`hs-row${on ? " is-on" : ""}${shown ? " is-open" : ""}`}
                  aria-pressed={on}
                  aria-expanded={shown}
                  onMouseEnter={playHoverSound}
                  onClick={(event) => {
                    playClickSound("soft");
                    clickCampaign(campaign.id, event);
                  }}
                >
                  <span className="hs-chev" aria-hidden="true">
                    <ChevronRightIcon size={18} />
                  </span>
                  <span className="hs-row-name">{campaign.name}</span>
                  <span className="hs-row-mode">{PLAY_LABELS[campaign.play]}</span>
                </button>
                <div
                  className={`hs-saves${shown ? " is-open" : ""}`}
                  onTransitionEnd={(event) => {
                    if (shown && event.propertyName === "grid-template-rows") reveal(event.currentTarget.parentElement);
                  }}
                >
                  <div className="hs-saves-in">
                    <SaveList
                      files={files[campaign.id]}
                      picked={selection.anchor === campaign.id ? selection.save : null}
                      onPick={(saveId) => pickSave(campaign.id, saveId)}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <div className="menu-enter-fade" style={{ animationDelay: "120ms" }}>
        <HostSelectDetail save={selected} />
      </div>

      {error ? (
        <div className="hs-error" role="alert">
          {error}
        </div>
      ) : null}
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
        {single && !onAutosave ? (
          <button
            type="button"
            className="hs-btn"
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              setPrompt("rename");
            }}
          >
            Rename
          </button>
        ) : null}
        {targets.length > 0 && !onAutosave ? (
          <button
            type="button"
            className="hs-btn"
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              setPrompt("delete");
            }}
          >
            Delete{targets.length > 1 ? ` (${targets.length})` : ""}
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
              // A save replaces the autosave when it loads, so ask first. The autosave itself is just the campaign.
              if (save) setPrompt("load");
              else onHost(single);
            }}
          >
            {sp ? "Play" : "Host"}
          </button>
        ) : null}
      </div>
      </div>
      {prompt === "delete" && targets.length > 0 ? (
        <ConfirmDialog
          aur={save ? "Delete save" : "Delete campaign"}
          title={save ? "Delete save?" : targets.length > 1 ? `Delete ${targets.length} campaigns?` : "Delete campaign?"}
          detail={
            save
              ? `${save.name} cannot be brought back.`
              : targets.length > 1
                ? "The campaigns and all their saves are erased. This cannot be undone."
                : "The campaign and all its saves are erased. This cannot be undone."
          }
          confirm="Delete"
          kind="bad"
          onCancel={() => setPrompt(null)}
          onConfirm={() => void deleteNow()}
        />
      ) : null}
      {prompt === "rename" && single ? (
        <NameDialog
          aur={save ? "Rename save" : "Rename campaign"}
          title={save ? "Rename save" : "Rename campaign"}
          initial={save ? save.name : single.name}
          problem={save ? undefined : campaignNameProblem}
          onCancel={() => setPrompt(null)}
          onRename={(name) => void renameNow(name)}
        />
      ) : null}
      {prompt === "load" && single && save ? (
        <ConfirmDialog
          aur="Load save"
          title="Load save?"
          detail="Progress that is not in a save is lost."
          confirm="Load"
          onCancel={() => setPrompt(null)}
          onConfirm={() => {
            setPrompt(null);
            onHost?.(single, save.id);
          }}
        />
      ) : null}
    </div>
  );
}

// The rows inside an open campaign: the autosave first, then the saves newest first.
function SaveList({ files, picked, onPick }: { files: Files | undefined; picked: string | null; onPick: (saveId: string) => void }) {
  if (!files) return <div className="hs-note">Reading saves</div>;
  if ("error" in files) return <div className="hs-note is-bad">{files.error}</div>;
  if (!files.files) return <div className="hs-note">No save on this PC</div>;
  const { autosave, saves } = files.files;
  return (
    <>
      <SaveRow name="Autosave" {...autosave} selected={picked === AUTOSAVE} onSelect={() => onPick(AUTOSAVE)} />
      {saves.map((row) => (
        <SaveRow key={row.id} name={row.name} turn={row.turn} savedAt={row.savedAt} selected={picked === row.id} onSelect={() => onPick(row.id)} />
      ))}
    </>
  );
}

/** Each campaign's saves, read from disk, and read again when `version` moves. */
function useCampaignFiles(ids: readonly string[], version: number): Readonly<Record<string, Files>> {
  const [files, setFiles] = useState<Readonly<Record<string, Files>>>({});
  const wanted = ids.join(",");
  useEffect(() => {
    let live = true;
    for (const id of wanted ? wanted.split(",") : []) {
      void LocalSaves.instance.campaignSaves(id).then((read) => {
        if (!live) return;
        const next: Files = read.isOk ? { files: read.value } : { error: read.error };
        setFiles((prev) => ({ ...prev, [id]: next }));
      });
    }
    return () => {
      live = false;
    };
  }, [wanted, version]);
  return files;
}

/** Fades the foot of the list while rows run on below it, and brings an opened campaign into view. */
function useListFade() {
  const listRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [fades, setFades] = useState(false);

  const measure = useCallback(() => {
    const list = listRef.current;
    if (list) setFades(list.scrollTop + list.clientHeight < list.scrollHeight - 1);
  }, []);

  useLayoutEffect(() => {
    measure();
    const inner = innerRef.current;
    if (!inner || typeof ResizeObserver === "undefined") return;
    // Opening a campaign, and its saves arriving, change the height without a new render of this list.
    const watch = new ResizeObserver(measure);
    watch.observe(inner);
    return () => watch.disconnect();
  }, [measure]);

  // Scrolls just far enough to show the whole card, or its top when it is taller than the list.
  const reveal = useCallback((card: HTMLElement | null) => {
    const list = listRef.current;
    if (!list || !card) return;
    const bottom = card.offsetTop + card.offsetHeight;
    if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTo?.({ top: Math.min(card.offsetTop, bottom - list.clientHeight), behavior: "smooth" });
    }
  }, []);

  return { listRef, innerRef, fades, onScroll: measure, reveal };
}

// The saves listed for a campaign, none while they are unknown.
function savesOf(files: Files | undefined) {
  return files && "files" in files && files.files ? files.files.saves : [];
}

// A selection holding just campaign `id`, or nothing when there is none.
function singleSelection(id: string | undefined): Selection {
  return id ? { anchor: id, ids: new Set([id]), save: null } : { anchor: null, ids: new Set(), save: null };
}

// `set` with `id` added, or removed when it was there.
function toggled(set: ReadonlySet<string>, id: string): Set<string> {
  const next = new Set(set);
  if (!next.delete(id)) next.add(id);
  return next;
}

// Every id from `from` to `to` in list order, both ends included.
function rangeBetween(ids: readonly string[], from: string, to: string): ReadonlySet<string> {
  const a = ids.indexOf(from);
  const b = ids.indexOf(to);
  if (a < 0 || b < 0) return new Set([to]);
  return new Set(ids.slice(Math.min(a, b), Math.max(a, b) + 1));
}

// Right-hand detail for the selected campaign.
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
