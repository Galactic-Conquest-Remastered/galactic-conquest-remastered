// Hub Map editor tab: pick a galaxy to open in the 3D editor.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ShippedCatalog, type ShippedGalaxyOption } from "../../app/ShippedCatalog";
import { BfButton, BfDialog, useDialogClose } from "../../ui/BfDialog";
import { MatchStartBar } from "../../ui/MatchStartBar";
import { ScrollFadeBox } from "../../ui/ScrollFadeBox";
import { playClickSound, playHoverSound } from "../../ui/sounds";
import { DEFAULT_GALAXY_ID } from "@shared/galaxy/defaults.js";
import { builtInTarget, deleteBuiltIn, makeBuiltIn } from "./devBuiltIns";
import { createBlankGalaxyDraft, draftFromDefinition, type EditorGalaxyDraft } from "./galaxyDraft";
import "./MapEditor.css";

/** Length of the workspace's me-ws-in fade (MapEditor.css). */
const WORKSPACE_FADE_MS = 450;
import { MapEditorWorkspace } from "./MapEditorWorkspace";

type MapEditorScreenProps = {
  decode?: boolean;
};

/** One button at the right end of a galaxy row. */
type RowAction = { label: string; onClick: () => void; make?: boolean };

// Lists blank, shipped, and saved galaxies; opening one mounts the full-screen editor.
export function MapEditorScreen({ decode = false }: MapEditorScreenProps) {
  const version = useSyncExternalStore(
    (listener) => ShippedCatalog.instance.subscribe(listener),
    () => ShippedCatalog.instance.getVersion(),
  );
  const galaxies = useMemo(() => {
    void version;
    return ShippedCatalog.instance.listGalaxies();
  }, [version]);
  const shipped = galaxies.filter((g) => ShippedCatalog.instance.isShippedGalaxy(g.id));
  const custom = galaxies.filter((g) => !ShippedCatalog.instance.isShippedGalaxy(g.id));
  const copies = useMemo(() => {
    void version;
    return ShippedCatalog.instance.listBuiltInCopies();
  }, [version]);
  const [session, setSession] = useState<{ draft: EditorGalaxyDraft; key: number; savedId: string | null } | null>(
    null,
  );
  const [doomed, setDoomed] = useState<ShippedGalaxyOption | null>(null);
  const [doomedBuiltIn, setDoomedBuiltIn] = useState<ShippedGalaxyOption | null>(null);
  const [promoting, setPromoting] = useState<ShippedGalaxyOption | null>(null);
  const [restoring, setRestoring] = useState(false);
  // True from opening a galaxy until its workspace is ready; the list shows the loading bar meanwhile.
  const [loading, setLoading] = useState(false);
  const loadingTimer = useRef<number | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [devError, setDevError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const counter = useRef(0);

  useEffect(() => {
    void ShippedCatalog.instance.ensureUserGalaxiesLoaded();
  }, []);

  const ids = useMemo(() => new Set(galaxies.map((g) => g.id)), [galaxies]);
  const shippedIds = useMemo(() => new Set(shipped.map((g) => g.id)), [shipped]);

  // Opens a draft in the editor with a fresh mount key; savedId is the catalog entry it came from (null for a new galaxy).
  function open(draft: EditorGalaxyDraft, savedId: string | null) {
    playClickSound("soft");
    counter.current += 1;
    setSession({ draft, key: counter.current, savedId });
    window.clearTimeout(loadingTimer.current);
    setLoading(true);
  }

  // Imports a .galaxy.json from disk and opens it.
  async function importFile(file: File | undefined) {
    if (!file) return;
    const result = await ShippedCatalog.instance.importGalaxyJson(await file.text());
    if (!result.ok) {
      setError(result.error);
      return;
    }
    open(draftFromDefinition(result.galaxy.definition), result.galaxy.id);
  }

  // Draws one list row with its right-hand action buttons.
  function row(label: string, meta: string, onOpen: () => void, actions: RowAction[] = []) {
    return (
      <div className="me-home-row" key={label + meta}>
        <button type="button" className="me-home-open" onMouseEnter={playHoverSound} onClick={onOpen}>
          <b>{label}</b>
          <span>{meta}</span>
        </button>
        {actions.map((action) => (
          <button
            key={action.label}
            type="button"
            className={`me-home-del${action.make ? " me-home-del--make" : ""}`}
            onMouseEnter={playHoverSound}
            onClick={action.onClick}
          >
            {action.label}
          </button>
        ))}
      </div>
    );
  }

  // Dev builds only: the built-in row can be deleted from content/galaxies, except the default galaxy.
  function builtInActions(g: ShippedGalaxyOption): RowAction[] {
    if (!import.meta.env.DEV || g.id === DEFAULT_GALAXY_ID) return [];
    return [{ label: "Delete", onClick: () => setDoomedBuiltIn(g) }];
  }

  // A saved galaxy's row: Delete, plus Make built-in in dev builds.
  function customActions(g: ShippedGalaxyOption): RowAction[] {
    const actions: RowAction[] = [{ label: "Delete", onClick: () => setDoomed(g) }];
    if (import.meta.env.DEV) actions.unshift({ label: "Make built-in", onClick: () => setPromoting(g), make: true });
    return actions;
  }

  return (
    <div className={`me-home${decode ? " me-home--in" : ""}`}>
      <div className="me-home-bar">
        <h2>Galaxies</h2>
        <div className="me-home-acts">
          {/* Dev builds only: drops saved copies of built-ins so the shipped galaxies show again. */}
          {import.meta.env.DEV ? (
            <button
              type="button"
              className="me-btn"
              disabled={copies.length === 0}
              title="Dev only: delete saved copies of the built-in galaxies so the shipped versions are used"
              onMouseEnter={playHoverSound}
              onClick={() => {
                playClickSound("soft");
                setRestoring(true);
              }}
            >
              Restore built-ins
            </button>
          ) : null}
          <button
            type="button"
            className="me-btn"
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              open(createBlankGalaxyDraft(ids, shippedIds), null);
            }}
          >
            New galaxy
          </button>
          <button
            type="button"
            className="me-btn"
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              fileRef.current?.click();
            }}
          >
            Import
          </button>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".json,application/json"
          hidden
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = "";
            void importFile(file);
          }}
        />
      </div>
      <ScrollFadeBox className="me-home-list">
        {/* Built-ins never change: saving one stores a new custom galaxy, which later saves update in place. */}
        {shipped.map((g) =>
          row(g.name, `${g.planetCount} worlds`, () => open(draftFromDefinition(g.definition), g.id), builtInActions(g)),
        )}
        {custom.map((g) =>
          row(g.name, `${g.planetCount} worlds`, () => open(draftFromDefinition(g.definition), g.id), customActions(g)),
        )}
      </ScrollFadeBox>

      {session ? (
        <MapEditorWorkspace
          key={session.key}
          initial={session.draft}
          savedId={session.savedId}
          onExit={() => {
            setSession(null);
            setLoading(false);
          }}
          // The bar stays until the workspace's fade-in (me-ws-in) has covered it.
          onReady={() => {
            loadingTimer.current = window.setTimeout(() => setLoading(false), WORKSPACE_FADE_MS);
          }}
        />
      ) : null}
      {loading ? <MatchStartBar secondsLeft={null} message="Loading planets…" /> : null}
      {import.meta.env.DEV && restoring ? (
        <RestoreDialog names={copies.map((g) => g.name)} onClose={() => setRestoring(false)} />
      ) : null}
      {doomed ? <DeleteDialog galaxy={doomed} onClose={() => setDoomed(null)} /> : null}
      {import.meta.env.DEV && doomedBuiltIn ? (
        <DeleteBuiltInDialog galaxy={doomedBuiltIn} onError={setDevError} onClose={() => setDoomedBuiltIn(null)} />
      ) : null}
      {import.meta.env.DEV && promoting ? (
        <MakeBuiltInDialog galaxy={promoting} onError={setDevError} onClose={() => setPromoting(null)} />
      ) : null}
      {error ? <ErrorDialog message={error} onClose={() => setError(null)} /> : null}
      {devError ? <ErrorDialog title="Built-in not changed" message={devError} onClose={() => setDevError(null)} /> : null}
    </div>
  );
}

// Confirms deleting a saved galaxy.
function DeleteDialog({ galaxy, onClose }: { galaxy: ShippedGalaxyOption; onClose: () => void }) {
  const [closing, dismiss] = useDialogClose(onClose);
  return (
    <BfDialog
      aur="GALAXY"
      title={`Delete ${galaxy.name}?`}
      size="narrow"
      closing={closing}
      onCancel={dismiss}
    >
      <div className="bf-dlg-acts">
        <BfButton
          kind="bad"
          onClick={() => {
            void ShippedCatalog.instance.deleteUserGalaxy(galaxy.id);
            dismiss();
          }}
        >
          Delete
        </BfButton>
        <BfButton onClick={dismiss}>Cancel</BfButton>
      </div>
    </BfDialog>
  );
}

// Dev only: confirms deleting a built-in galaxy's file from content/galaxies.
function DeleteBuiltInDialog({
  galaxy,
  onError,
  onClose,
}: {
  galaxy: ShippedGalaxyOption;
  onError: (message: string) => void;
  onClose: () => void;
}) {
  const [closing, dismiss] = useDialogClose(onClose);
  return (
    <BfDialog aur="GALAXY" title={`Delete built-in ${galaxy.name}?`} closing={closing} onCancel={dismiss}>
      <p className="bf-dlg-detail">Deletes content/galaxies/{galaxy.id}.galaxy.json.</p>
      <div className="bf-dlg-acts">
        <BfButton
          kind="bad"
          onClick={() => {
            deleteBuiltIn(galaxy.id).catch((err: unknown) => onError(err instanceof Error ? err.message : String(err)));
            dismiss();
          }}
        >
          Delete
        </BfButton>
        <BfButton onClick={dismiss}>Cancel</BfButton>
      </div>
    </BfDialog>
  );
}

// Dev only: confirms writing a saved galaxy into content/galaxies, over the built-in it copies when it is a copy.
function MakeBuiltInDialog({
  galaxy,
  onError,
  onClose,
}: {
  galaxy: ShippedGalaxyOption;
  onError: (message: string) => void;
  onClose: () => void;
}) {
  const [closing, dismiss] = useDialogClose(onClose);
  const target = builtInTarget(galaxy);
  return (
    <BfDialog
      aur="GALAXY"
      title={target.replaces ? `Replace built-in ${target.name}?` : `Make ${galaxy.name} built-in?`}
      closing={closing}
      onCancel={dismiss}
    >
      <p className="bf-dlg-detail">Writes content/galaxies/{target.id}.galaxy.json and removes the saved copy.</p>
      <div className="bf-dlg-acts">
        <BfButton
          kind="hot"
          onClick={() => {
            makeBuiltIn(galaxy).catch((err: unknown) => onError(err instanceof Error ? err.message : String(err)));
            dismiss();
          }}
        >
          {target.replaces ? "Replace" : "Make built-in"}
        </BfButton>
        <BfButton onClick={dismiss}>Cancel</BfButton>
      </div>
    </BfDialog>
  );
}

// Dev only: confirms deleting every saved copy of a built-in galaxy.
function RestoreDialog({ names, onClose }: { names: string[]; onClose: () => void }) {
  const [closing, dismiss] = useDialogClose(onClose);
  return (
    <BfDialog aur="GALAXY" title="Restore built-ins?" closing={closing} onCancel={dismiss}>
      <p className="bf-dlg-detail">
        Deletes your saved {names.join(", ")} and uses the built-in galaxies again. This cannot be undone.
      </p>
      <div className="bf-dlg-acts">
        <BfButton
          kind="bad"
          onClick={() => {
            void ShippedCatalog.instance.removeBuiltInCopies();
            dismiss();
          }}
        >
          Restore
        </BfButton>
        <BfButton onClick={dismiss}>Cancel</BfButton>
      </div>
    </BfDialog>
  );
}

// Shows why a galaxy file was rejected, or why a dev built-in change failed.
function ErrorDialog({
  title = "Invalid galaxy file",
  message,
  onClose,
}: {
  title?: string;
  message: string;
  onClose: () => void;
}) {
  const [closing, dismiss] = useDialogClose(onClose);
  return (
    <BfDialog aur="IMPORT" title={title} closing={closing} onCancel={dismiss}>
      <p className="bf-dlg-detail">{message}</p>
      <div className="bf-dlg-acts">
        <BfButton kind="hot" onClick={dismiss}>
          OK
        </BfButton>
      </div>
    </BfDialog>
  );
}
