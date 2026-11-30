// Mods page left panel: installed mods (packs as one row), import, delete; Add puts the selection into the open collection.
import { Fragment, useState, type ReactNode } from "react";
import { BfButton, ConfirmDialog } from "../../ui/BfDialog.js";
import { TrashIcon } from "../../ui/icons.js";
import { playClickSound, playHoverSound } from "../../ui/sounds.js";
import { catalogModKey, type ModCatalog } from "../catalog/ModCatalogStore.js";
import { useStoreValue } from "../container/hooks.js";
import { ModServices } from "../ModServices.js";
import { ModSettingsViewMapper } from "../settings/ModSettingsViewMapper.js";
import { importPercent, megabytesLabel } from "./importProgress.js";
import type { ImportProgress, LibraryMod } from "../types.js";
import { deletionPaths, packParts, topLevelMods } from "./installedPacks.js";

export type InstalledViewProps = {
  mods: readonly LibraryMod[];
  /** Last library load or delete error, if any. */
  error: string | null;
  /** Picks files and imports them; resolves with the first failure, or null. */
  onImport: () => Promise<string | null>;
  onDelete: (paths: readonly string[]) => void | Promise<void>;
  /** Collection being edited; Add puts the selection into it. */
  target?: ModCatalog | null;
  /** Adds the current selection to the open collection. */
  onAddSelected?: () => void;
  /** Selected installed-mod paths. */
  picked: ReadonlySet<string>;
  /** Replaces the current selection. */
  onPicked: (next: ReadonlySet<string>) => void;
  /** Right-hand panel (collection list or editor). */
  side: ReactNode;
  /** Stagger rows on first hub enter / tab slide-in. */
  fadeIn?: boolean;
  /** False until the first mods_list returns, so the empty copy does not flash. */
  ready?: boolean;
};

// Import notice: the file being copied in, then a bar with megabytes once its size is known.
function ImportStatus({ progress }: { progress: ImportProgress }) {
  const percent = importPercent(progress.writtenBytes, progress.totalBytes);
  return (
    <div className="mp-import" role="status">
      <p className="mp-import-name">Importing {progress.file}</p>
      {percent !== null ? (
        <>
          <div className="mp-import-bar" aria-hidden="true">
            <i style={{ width: `${percent}%` }} />
          </div>
          <span className="mp-import-size">
            {megabytesLabel(progress.writtenBytes)} / {megabytesLabel(progress.totalBytes)}
          </span>
        </>
      ) : null}
    </div>
  );
}

// Installed mod browser.
export function InstalledView({
  mods,
  error,
  onImport,
  onDelete,
  target = null,
  onAddSelected,
  picked,
  onPicked,
  side,
  fadeIn = false,
  ready = true,
}: InstalledViewProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [importNotice, setImportNotice] = useState<string | null>(null);
  // Packs whose parts are listed under them.
  const [openPacks, setOpenPacks] = useState<ReadonlySet<string>>(new Set());
  const sizeOf = ModSettingsViewMapper.instance.sizeLabel;
  // A big archive takes a while to unpack; the store keeps the notice when the player leaves and comes back.
  const importing = useStoreValue(ModServices.instance.importing);

  const rows = topLevelMods(mods);
  const keys0 = new Set((target?.mods ?? []).map(catalogModKey));
  const chosen = rows.filter((mod) => picked.has(mod.path));
  const allOn = rows.length > 0 && chosen.length === rows.length;
  const addable = chosen.filter((mod) => !keys0.has(catalogModKey(mod)));

  // Adds or removes one row without touching the rest.
  function toggle(path: string) {
    const next = new Set(picked);
    if (!next.delete(path)) next.add(path);
    onPicked(next);
  }

  // Shows or hides one pack's parts.
  function togglePack(path: string) {
    const next = new Set(openPacks);
    if (!next.delete(path)) next.add(path);
    setOpenPacks(next);
  }

  // Body click: that row only.
  function pickOnly(path: string) {
    onPicked(new Set([path]));
  }

  // Opens the file dialog and imports each picked mod or archive; the first failure is shown.
  async function importFromComputer() {
    setImportNotice(null);
    setImportNotice(await onImport());
  }

  const panel = (
    <section
      className={`mp-panel mp-installed${fadeIn ? " menu-enter-fade" : ""}`}
      style={fadeIn ? { animationDelay: "40ms" } : undefined}
      aria-label="Installed mods"
    >
      <header className="mp-hd">
        <h2>{ready ? `Installed · ${rows.length}` : "Installed"}</h2>
        <div className="mp-acts">
          <BfButton kind="hot" disabled={importing !== null} onClick={() => void importFromComputer()}>
            Import
          </BfButton>
          <button
            type="button"
            className="mp-icon-btn"
            aria-label="Delete selected mods"
            disabled={chosen.length === 0}
            onMouseEnter={playHoverSound}
            onClick={() => {
              if (chosen.length === 0) return;
              playClickSound("soft");
              setConfirmDelete(true);
            }}
          >
            <TrashIcon />
          </button>
          {target ? (
            <BfButton disabled={addable.length === 0} onClick={onAddSelected}>
              Add
            </BfButton>
          ) : null}
        </div>
      </header>

      {importing ? <ImportStatus progress={importing} /> : null}
      {error || importNotice ? <p className="mp-empty mp-miss">{error ?? importNotice}</p> : null}
      {!ready ? null : rows.length === 0 ? (
        <div className="mp-blank">
          <div className="mp-aur">Installed mods</div>
          <h2>Nothing installed</h2>
        </div>
      ) : (
        <div className="mp-scroll">
          <button
            type="button"
            className="mp-pickall"
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              onPicked(allOn ? new Set() : new Set(rows.map((mod) => mod.path)));
            }}
          >
            <span className={`mp-chk${allOn ? " is-on" : ""}`} aria-hidden="true" />
            {allOn ? "Clear selection" : "Select all"}
            {chosen.length > 0 ? <small>{chosen.length} selected</small> : null}
          </button>
          {rows.map((mod, i) => {
            const on = picked.has(mod.path);
            const parts = packParts(mod, mods);
            const open = parts.length > 0 && openPacks.has(mod.path);
            return (
              <Fragment key={mod.path}>
                <div
                  className={`mp-inst${on ? " is-on" : ""}${fadeIn ? " menu-enter-fade" : ""}`}
                  style={fadeIn ? { animationDelay: `${80 + Math.min(i, 8) * 40}ms` } : undefined}
                >
                  <button
                    type="button"
                    className="mp-chk-btn"
                    aria-label={on ? `Deselect ${mod.name}` : `Select ${mod.name}`}
                    aria-pressed={on}
                    onMouseEnter={playHoverSound}
                    onClick={() => {
                      playClickSound("soft");
                      toggle(mod.path);
                    }}
                  >
                    <span className={`mp-chk${on ? " is-on" : ""}`} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="mp-inst-main"
                    aria-pressed={on}
                    onMouseEnter={playHoverSound}
                    onClick={() => {
                      playClickSound("soft");
                      pickOnly(mod.path);
                    }}
                  >
                    <span className="mp-thumb mp-thumb--ph" aria-hidden="true" />
                    <span className="mp-mod-name">
                      <b>{mod.name}</b>
                      <small>{mod.version}</small>
                    </span>
                    <span className="mp-mod-size">{sizeOf(mod.fileSize)}</span>
                  </button>
                  {parts.length > 0 ? (
                    <div className="mp-inst-acts">
                      <button
                        type="button"
                        className="mp-parts-btn"
                        aria-expanded={open}
                        onMouseEnter={playHoverSound}
                        onClick={() => {
                          playClickSound("soft");
                          togglePack(mod.path);
                        }}
                      >
                        {parts.length} parts
                      </button>
                    </div>
                  ) : null}
                </div>
                {open ? (
                  <div className="mp-parts" role="list" aria-label={`${mod.name} parts`}>
                    {parts.map((part) => (
                      <div key={part.path} className="mp-part" role="listitem">
                        <span className="mp-mod-name">
                          <b>{part.name}</b>
                          <small>{part.version}</small>
                        </span>
                        <span className="mp-mod-size">{sizeOf(part.fileSize)}</span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </Fragment>
            );
          })}
        </div>
      )}

      {confirmDelete ? (
        <ConfirmDialog
          aur="Delete mods"
          title={`Delete ${chosen.length} mod${chosen.length === 1 ? "" : "s"}?`}
          confirm="Delete"
          kind="bad"
          onConfirm={() => {
            onDelete(deletionPaths(chosen.map((mod) => mod.path), mods));
            onPicked(new Set());
            setConfirmDelete(false);
          }}
          onCancel={() => setConfirmDelete(false)}
        />
      ) : null}
    </section>
  );

  return (
    <div className="mp-split mp-add">
      {panel}
      <div className={fadeIn ? "menu-enter-fade" : undefined} style={fadeIn ? { animationDelay: "80ms" } : undefined}>
        {side}
      </div>
    </div>
  );
}
