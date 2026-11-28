// Mods page left panel: installed mods (packs as one row), import, delete; Add puts the selection into the open collection.
import { isTauri } from "@tauri-apps/api/core";
import { Fragment, useState, type ReactNode } from "react";
import { BfButton, ConfirmDialog } from "../../ui/BfDialog.js";
import { FolderIcon, TrashIcon } from "../../ui/icons.js";
import { isNexusImage } from "../browser/nexusBanner.js";
import { playClickSound, playHoverSound } from "../../ui/sounds.js";
import { catalogModKey, type ModCatalog } from "../catalog/ModCatalogStore.js";
import { NexusLinkButton } from "../link/NexusLinkDialog.js";
import { useStoreValue } from "../container/hooks.js";
import { ModServices } from "../ModServices.js";
import { ModSettingsViewMapper } from "../settings/ModSettingsViewMapper.js";
import { downloadPercent, megabytesLabel } from "../browser/nxmProgress.js";
import type { ImportProgress, LibraryMod } from "../types.js";
import { deletionPaths, packParts, topLevelMods } from "./installedPacks.js";

export type InstalledViewProps = {
  mods: readonly LibraryMod[];
  /** Last library load or delete error, if any. */
  error: string | null;
  /** Resolves with an error message, or null when the import worked. */
  onImport: (source: string) => Promise<string | null>;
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
  /** Nexus thumbnail for a row, if we stored one. */
  pictureUrl?: (mod: LibraryMod) => string | undefined;
  /** True for a server mod with no Nexus link yet (it cannot sync). */
  isUnlinked?: (mod: LibraryMod) => boolean;
  /** Stagger rows on first hub enter / tab slide-in. */
  fadeIn?: boolean;
  /** False until the first mods_list returns, so the empty copy does not flash. */
  ready?: boolean;
};

// Folder path from a hidden directory input (browser / when the shell picker is unavailable).
function pickFolderInput(): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.setAttribute("webkitdirectory", "");
    input.addEventListener("change", () => {
      const file = input.files?.[0] as (File & { path?: string }) | undefined;
      if (!file?.path) {
        resolve(null);
        return;
      }
      const cut = Math.max(file.path.lastIndexOf("\\"), file.path.lastIndexOf("/"));
      resolve(cut > 0 ? file.path.slice(0, cut) : file.path);
    });
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

// Last part of a Windows or POSIX path.
function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).pop() ?? path;
}

// Import notice: the file being copied in, then a bar with megabytes once its size is known.
function ImportStatus({ progress }: { progress: ImportProgress }) {
  const percent = downloadPercent(progress.writtenBytes, progress.totalBytes);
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

// Native file dialog (mods and archives) on desktop, directory input otherwise.
async function pickImportSources(): Promise<string[] | null> {
  if (isTauri()) {
    const picked = await ModServices.instance.library.pickImport();
    if (picked.isOk) return picked.value;
  }
  const folder = await pickFolderInput();
  return folder ? [folder] : null;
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
  pictureUrl,
  isUnlinked,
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

  // Opens a file dialog and imports each picked mod or archive; the first failure is shown.
  async function importFromComputer() {
    const sources = await pickImportSources();
    if (!sources || sources.length === 0) return;
    const failures: string[] = [];
    setImportNotice(null);
    try {
      for (const source of sources) {
        ModServices.instance.importing.set({ file: fileName(source), writtenBytes: 0, totalBytes: 0 });
        const message = await onImport(source);
        if (message) failures.push(message);
      }
    } finally {
      ModServices.instance.importing.set(null);
    }
    setImportNotice(failures[0] ?? null);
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
          <button
            type="button"
            className="mp-icon-btn"
            aria-label="Import from computer"
            disabled={importing !== null}
            onMouseEnter={playHoverSound}
            onClick={() => {
              playClickSound("soft");
              void importFromComputer();
            }}
          >
            <FolderIcon />
          </button>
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
            const thumb = pictureUrl?.(mod);
            const unlinked = isUnlinked?.(mod) ?? false;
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
                    {isNexusImage(thumb) ? (
                      <img className="mp-thumb" src={thumb} alt="" loading="lazy" />
                    ) : (
                      <span className="mp-thumb mp-thumb--ph" aria-hidden="true" />
                    )}
                    <span className="mp-mod-name">
                      <b>{mod.name}</b>
                      <small>{mod.version}</small>
                    </span>
                    {unlinked ? <span className="mp-nolink">No Nexus link</span> : null}
                    <span className="mp-mod-size">{sizeOf(mod.fileSize)}</span>
                  </button>
                  {unlinked || parts.length > 0 ? (
                    <div className="mp-inst-acts">
                      {unlinked ? <NexusLinkButton mod={mod} /> : null}
                      {parts.length > 0 ? (
                        <button
                          type="button"
                          className="nld-btn"
                          aria-expanded={open}
                          onMouseEnter={playHoverSound}
                          onClick={() => {
                            playClickSound("soft");
                            togglePack(mod.path);
                          }}
                        >
                          {parts.length} parts
                        </button>
                      ) : null}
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
