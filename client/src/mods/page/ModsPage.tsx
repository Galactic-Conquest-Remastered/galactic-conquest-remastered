// Hub Mods tab: import mods, build mod collections, and a Browse tab that opens Nexus Mods in the browser.
import { useCallback, useEffect, useState } from "react";
import { ConfirmDialog, NoticeDialog } from "../../ui/BfDialog.js";
import { PaneTransit } from "../../ui/PaneTransit.js";
import { playClickSound, playHoverSound } from "../../ui/sounds.js";
import { entriesFromLibrary } from "../catalog/catalogEntries.js";
import { DefaultCollection, useDefaultCollectionId } from "../catalog/DefaultCollection.js";
import { catalogModKey, ModCatalogStore, useModCatalogs } from "../catalog/ModCatalogStore.js";
import { hasIoiPatchFirst } from "../catalog/supportedIoi.js";
import { BrowsePanel } from "../browser/BrowsePanel.js";
import { useInstalledLibrary } from "../container/hooks.js";
import { ModServices } from "../ModServices.js";
import { CollectionsView } from "./CollectionsView.js";
import { InstalledView } from "./InstalledView.js";
import "./ModsPage.css";

type ModsView = "mods" | "browse";

const SUB_TABS: { id: ModsView; label: string }[] = [
  { id: "mods", label: "Mods" },
  { id: "browse", label: "Browse" },
];
const SUB_ORDER: readonly ModsView[] = ["mods", "browse"];

type ModsPageProps = {
  /** First hub visit: stagger the panels. */
  enter?: boolean;
  /** Hub tab slide-in: same stagger, left to right. */
  decode?: boolean;
};

// Mods tab body: installed mods beside the collection list/editor, or the Browse panel.
export function ModsPage({ enter: enterProp = false, decode: decodeProp = false }: ModsPageProps) {
  // Frozen at mount so the pane going in -> static does not cut the entrance short.
  const [enter] = useState(enterProp);
  const [decode] = useState(decodeProp);
  const store = ModCatalogStore.instance;
  const collections = useModCatalogs();
  const defaultId = useDefaultCollectionId();
  const snapshot = useInstalledLibrary();
  const library = snapshot ?? [];
  const libraryReady = snapshot !== null;
  const [view, setView] = useState<ModsView>("mods");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [orderWarning, setOrderWarning] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());

  // Re-reads the mods folder.
  const refreshLibrary = useCallback(async () => {
    const result = await ModServices.instance.refreshLibrary();
    if (result.isOk) setLibraryError(null);
    else setLibraryError(result.error.message);
  }, []);

  // Reload whenever the tab changes, since the player may have imported or Kyber downloaded mods meanwhile.
  useEffect(() => {
    void refreshLibrary();
  }, [view, refreshLibrary]);

  const installed = new Set(library.map(catalogModKey));
  const editing = collections.find((collection) => collection.id === editingId) ?? null;
  const deleting = collections.find((collection) => collection.id === deleteId) ?? null;
  const selected = library.filter((mod) => picked.has(mod.path));
  const fadeIn = enter || decode;

  // Puts the selected installed mods into a collection, and warns when that leaves IOI behind its patch.
  function addSelected(id: string) {
    if (selected.length === 0 || store.addMods(id, entriesFromLibrary(selected)) === 0) return;
    const mods = store.get().find((collection) => collection.id === id)?.mods ?? [];
    if (hasIoiPatchFirst(mods)) setOrderWarning(true);
  }

  // Imports the files the player picks; the first failure is shown on the panel.
  async function importMods(): Promise<string | null> {
    const outcomes = await ModServices.instance.pickAndImport();
    if (outcomes) setLibraryError(null);
    return outcomes?.find((outcome) => outcome.error !== undefined)?.error ?? null;
  }

  const fade = fadeIn ? " menu-enter-fade" : "";

  return (
    <div className="mp-root">
      <nav className={`mp-sub${fade}`} style={fadeIn ? { animationDelay: "0ms" } : undefined} aria-label="Mods">
        {SUB_TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            className={`mp-sub-tab${view === tab.id ? " is-on" : ""}`}
            onMouseEnter={playHoverSound}
            onClick={() => {
              if (view === tab.id) return;
              playClickSound("soft");
              setView(tab.id);
            }}
          >
            {tab.label}
          </button>
        ))}
      </nav>

      <PaneTransit pane={view} order={SUB_ORDER} mode="tabs">
        {(id) =>
          id === "mods" ? (
            <InstalledView
              mods={library}
              ready={libraryReady}
              error={libraryError}
              target={editing}
              picked={picked}
              fadeIn={fadeIn}
              onPicked={setPicked}
              onAddSelected={() => {
                if (editing) addSelected(editing.id);
              }}
              onImport={importMods}
              onDelete={async (paths) => {
                const result = await ModServices.instance.library.remove(paths);
                if (result.isErr) setLibraryError(result.error.message);
                await refreshLibrary();
              }}
              side={
                <CollectionsView
                  collections={collections}
                  editingId={editingId}
                  onEdit={setEditingId}
                  onCreate={() => store.create("New collection")}
                  onRename={(id, name) => store.rename(id, name)}
                  isNameTaken={(id, name) => store.isNameTaken(name, id)}
                  onDuplicate={(id) => store.duplicate(id)}
                  onDelete={setDeleteId}
                  onAddSelected={addSelected}
                  canAddTo={(id) => {
                    const held = new Set((collections.find((c) => c.id === id)?.mods ?? []).map(catalogModKey));
                    return selected.some((mod) => !held.has(catalogModKey(mod)));
                  }}
                  onRemoveMod={(id, key) => store.removeMod(id, key)}
                  onMoveMod={(id, from, to) => store.moveMod(id, from, to)}
                  installed={installed}
                  defaultId={defaultId}
                  onToggleDefault={(id) => DefaultCollection.instance.toggle(id)}
                />
              }
            />
          ) : (
            <section className={`mp-panel mp-browse${fade}`} style={fadeIn ? { animationDelay: "80ms" } : undefined}>
              <BrowsePanel />
            </section>
          )
        }
      </PaneTransit>
      {orderWarning ? (
        <NoticeDialog
          aur="Load order"
          title="Swap the IOI order"
          detail="Put Instant Online Improvements first and its compatibility patch after it, or the game will crash."
          onClose={() => setOrderWarning(false)}
        />
      ) : null}
      {deleting ? (
        <ConfirmDialog
          aur="Delete collection"
          title={`Delete ${deleting.name}?`}
          confirm="Delete"
          kind="bad"
          onConfirm={() => {
            store.remove(deleting.id);
            if (editingId === deleting.id) setEditingId(null);
            setDeleteId(null);
          }}
          onCancel={() => setDeleteId(null)}
        />
      ) : null}
    </div>
  );
}
