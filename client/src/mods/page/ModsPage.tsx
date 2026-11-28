// Hub Mods tab: build mod collections and browse Nexus to fill them.
import { useCallback, useEffect, useRef, useState } from "react";
import { ConfirmDialog } from "../../ui/BfDialog.js";
import { PaneTransit } from "../../ui/PaneTransit.js";
import { playClickSound, playHoverSound } from "../../ui/sounds.js";
import { entriesFromLibrary, hasNexusIds, nexusModPage } from "../catalog/catalogEntries.js";
import { DefaultCollection, useDefaultCollectionId } from "../catalog/DefaultCollection.js";
import { ModLibraryMetaStore, useLibraryMeta } from "../catalog/LibraryMetaStore.js";
import { catalogModKey, ModCatalogStore, useModCatalogs } from "../catalog/ModCatalogStore.js";
import { applyNexusLink, checkNexusLink } from "../catalog/nexusLink.js";
import { backfillThumbnails } from "../browser/thumbnailBackfill.js";
import { NxmBrowsePanel } from "../browser/NxmBrowsePanel.js";
import { useInstalledLibrary } from "../container/hooks.js";
import { ModServices } from "../ModServices.js";
import type { LibraryMod } from "../types.js";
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

// Mods tab body: installed mods beside the collection list/editor, or the Nexus browser.
export function ModsPage({ enter: enterProp = false, decode: decodeProp = false }: ModsPageProps) {
  // Frozen at mount so the pane going in -> static does not cut the entrance short.
  const [enter] = useState(enterProp);
  const [decode] = useState(decodeProp);
  const store = ModCatalogStore.instance;
  const collections = useModCatalogs();
  const defaultId = useDefaultCollectionId();
  const libraryMeta = useLibraryMeta();
  const snapshot = useInstalledLibrary();
  const library = snapshot ?? [];
  const libraryReady = snapshot !== null;
  // Mods already asked of Nexus for a missing thumbnail this session.
  const thumbsAttempted = useRef(new Set<string>());
  useEffect(() => {
    if (!snapshot) return;
    void backfillThumbnails(ModServices.instance.nexus, ModLibraryMetaStore.instance, snapshot, thumbsAttempted.current);
  }, [snapshot]);
  const [view, setView] = useState<ModsView>("mods");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleteId, setDeleteId] = useState<string | null>(null);
  const [libraryError, setLibraryError] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());

  // Re-reads the mods folder.
  const refreshLibrary = useCallback(async () => {
    const result = await ModServices.instance.refreshLibrary();
    if (result.isOk) setLibraryError(null);
    else setLibraryError(result.error.message);
  }, []);

  // Reload whenever the tab changes, since Nexus downloads land on disk meanwhile.
  useEffect(() => {
    void refreshLibrary();
  }, [view, refreshLibrary]);

  const installed = new Set(library.map(catalogModKey));
  const editing = collections.find((collection) => collection.id === editingId) ?? null;
  const deleting = collections.find((collection) => collection.id === deleteId) ?? null;
  const selected = library.filter((mod) => picked.has(mod.path));
  const fadeIn = enter || decode;

  // Puts the selected installed mods into a collection; server mods without a Nexus link join it unsynced.
  async function addSelected(id: string) {
    if (selected.length === 0) return;
    const { entries } = await entriesFromLibrary(selected, ModServices.instance.nexus, libraryMeta);
    if (entries.length > 0) {
      store.addMods(id, entries);
      ModLibraryMetaStore.instance.record(entries.filter(hasNexusIds));
    }
  }

  // True for an installed server mod with no Nexus file in its header index or the stored meta.
  function isUnlinked(mod: LibraryMod): boolean {
    if (mod.scope !== "server" || hasNexusIds(mod)) return false;
    const meta = libraryMeta.get(catalogModKey(mod));
    return !(meta && hasNexusIds(meta));
  }

  // After an import: links what a known Nexus page resolves to a file of this version; the rest wait for Add link.
  async function linkImported(mods: readonly LibraryMod[]): Promise<void> {
    for (const mod of mods.filter(isUnlinked)) {
      // A Nexus archive name already gave the mod id; otherwise the page the author typed into the header.
      const page = mod.nexusModId ? nexusModPage(mod.nexusModId) : mod.link;
      const outcome = page ? await checkNexusLink(ModServices.instance.nexus, page, mod) : null;
      if (outcome?.kind === "linked") applyNexusLink(mod, outcome);
    }
  }

  // Thumbnail from download meta, else from a collection that already lists the mod.
  function thumbOf(mod: LibraryMod): string | undefined {
    const fromMeta = libraryMeta.get(catalogModKey(mod))?.pictureUrl;
    if (fromMeta) return fromMeta;
    for (const collection of collections) {
      const row = collection.mods.find((entry) => catalogModKey(entry) === catalogModKey(mod));
      if (row?.pictureUrl) return row.pictureUrl;
    }
    return undefined;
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
              pictureUrl={thumbOf}
              isUnlinked={isUnlinked}
              picked={picked}
              fadeIn={fadeIn}
              onPicked={setPicked}
              onAddSelected={() => {
                if (editing) void addSelected(editing.id);
              }}
              onImport={async (source) => {
                const result = await ModServices.instance.library.importFrom(source, (progress) => ModServices.instance.importing.set(progress));
                if (result.isErr) return result.error.message;
                // Nexus ids read off a Nexus archive name let imported server mods join collections.
                ModLibraryMetaStore.instance.record(
                  result.value.filter((mod) => mod.nexusModId).map((mod) => ({ name: mod.name, version: mod.version, nexusModId: mod.nexusModId })),
                );
                await refreshLibrary();
                void linkImported(result.value);
                return null;
              }}
              onDelete={async (paths) => {
                const removed = library.filter((mod) => paths.includes(mod.path));
                const result = await ModServices.instance.library.remove(paths);
                if (result.isErr) setLibraryError(result.error.message);
                else ModLibraryMetaStore.instance.drop(removed);
                await refreshLibrary();
              }}
              side={
                <CollectionsView
                  collections={collections}
                  editingId={editingId}
                  onEdit={setEditingId}
                  onCreate={() => store.create("New collection")}
                  onRename={(id, name) => store.rename(id, name)}
                  onDuplicate={(id) => store.duplicate(id)}
                  onDelete={setDeleteId}
                  onAddSelected={(id) => void addSelected(id)}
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
              <NxmBrowsePanel />
            </section>
          )
        }
      </PaneTransit>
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
