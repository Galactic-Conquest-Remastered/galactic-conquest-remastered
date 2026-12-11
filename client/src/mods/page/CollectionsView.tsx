// Mods page side panel: collection list; clicking a row drops down its ordered mods.
import { Fragment, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { BfButton } from "../../ui/BfDialog.js";
import { CloseIcon, CopyIcon, PencilIcon, PlusIcon, StarIcon, TrashIcon } from "../../ui/icons.js";
import { playClickSound, playHoverSound } from "../../ui/sounds.js";
import { catalogBytes, catalogModKey, type ModCatalog } from "../catalog/ModCatalogStore.js";
import { ModSettingsViewMapper } from "../settings/ModSettingsViewMapper.js";
import { dropIndexAt } from "./collectionOrder.js";

export type CollectionsViewProps = {
  collections: readonly ModCatalog[];
  /** Collection whose mods are dropped down; null when all are closed. */
  editingId: string | null;
  /** Opens a collection, or closes it with null. */
  onEdit: (id: string | null) => void;
  onCreate: () => void;
  onRename: (id: string, name: string) => void;
  /** True when another collection than `id` already uses this name. */
  isNameTaken: (id: string, name: string) => boolean;
  onDuplicate: (id: string) => void;
  onDelete: (id: string) => void;
  onRemoveMod: (id: string, key: string) => void;
  onMoveMod: (id: string, from: number, to: number) => void;
  /** Adds the current installed selection to this collection. */
  onAddSelected: (id: string) => void;
  /** True when the selection has a mod this collection does not hold yet. */
  canAddTo: (id: string) => boolean;
  /** Keys (name+version) of mods present in the mods folder. */
  installed: ReadonlySet<string>;
  /** Collection that new campaign settings pick on open; null when none. */
  defaultId: string | null;
  /** Makes this collection the default, or clears it when it already is. */
  onToggleDefault: (id: string) => void;
};

// "12 mods · 1.2 GB" caption for one mod list.
function caption(collection: ModCatalog): string {
  const size = ModSettingsViewMapper.instance.sizeLabel(catalogBytes(collection.mods));
  const count = `${collection.mods.length} mod${collection.mods.length === 1 ? "" : "s"}`;
  return size === "—" ? count : `${count} · ${size}`;
}

// Square icon button for a collection row action.
function RowButton({
  label,
  onClick,
  on = false,
  children,
}: {
  label: string;
  onClick: () => void;
  /** Lit state, for a toggle that is currently set. */
  on?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={`mp-icon-btn${on ? " is-on" : ""}`}
      aria-label={label}
      aria-pressed={on}
      title={label}
      onMouseEnter={playHoverSound}
      onClick={() => {
        playClickSound("soft");
        onClick();
      }}
    >
      {children}
    </button>
  );
}

// Side panel: collection rows, each with a drop-down mod list.
export function CollectionsView({
  collections,
  editingId,
  onEdit,
  onCreate,
  onRename,
  isNameTaken,
  onDuplicate,
  onDelete,
  onRemoveMod,
  onMoveMod,
  onAddSelected,
  canAddTo,
  installed,
  defaultId,
  onToggleDefault,
}: CollectionsViewProps) {
  const [renamingId, setRenamingId] = useState<string | null>(null);

  return (
    <section className="mp-panel mp-detail" aria-label="Collections">
      <header className="mp-hd">
        <h2>Collections · {collections.length}</h2>
        <BfButton onClick={onCreate}>New collection</BfButton>
      </header>
      {collections.length === 0 ? (
        <div className="mp-blank">
          <div className="mp-aur">Mod collections</div>
          <h2>Make your first mod collection</h2>
        </div>
      ) : (
        <div className="mp-scroll">
          {collections.map((collection) => {
            const open = collection.id === editingId;
            return (
              <div key={collection.id} className="mp-cgrp">
                <div className={`mp-crow${open ? " is-open" : ""}`}>
                  {renamingId === collection.id ? (
                    <RenameField
                      name={collection.name}
                      isTaken={(next) => isNameTaken(collection.id, next)}
                      onDone={(next) => {
                        if (next) onRename(collection.id, next);
                        setRenamingId(null);
                      }}
                    />
                  ) : (
                    <button
                      type="button"
                      className="mp-crow-main"
                      aria-expanded={open}
                      onMouseEnter={playHoverSound}
                      onClick={() => {
                        playClickSound("soft");
                        onEdit(open ? null : collection.id);
                      }}
                    >
                      <span className="mp-cat-name">{collection.name}</span>
                      <span className="mp-cat-sub">{caption(collection)}</span>
                    </button>
                  )}
                  {canAddTo(collection.id) ? (
                    <RowButton label="Add selected" onClick={() => onAddSelected(collection.id)}>
                      <PlusIcon />
                    </RowButton>
                  ) : null}
                  <RowButton
                    label={collection.id === defaultId ? "Remove default" : "Set as default"}
                    on={collection.id === defaultId}
                    onClick={() => onToggleDefault(collection.id)}
                  >
                    <StarIcon size={18} />
                  </RowButton>
                  <RowButton label="Rename" onClick={() => setRenamingId(collection.id)}>
                    <PencilIcon size={18} />
                  </RowButton>
                  <RowButton label="Duplicate" onClick={() => onDuplicate(collection.id)}>
                    <CopyIcon />
                  </RowButton>
                  <RowButton label="Delete" onClick={() => onDelete(collection.id)}>
                    <TrashIcon />
                  </RowButton>
                </div>
                <div className={`mp-drop${open ? " is-open" : ""}`} aria-hidden={!open}>
                  <div className="mp-drop-in">
                    <CollectionMods
                      collection={collection}
                      open={open}
                      installed={installed}
                      onRemoveMod={onRemoveMod}
                      onMoveMod={onMoveMod}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

// Inline name box. A full click outside commits; mousedown alone does not. A taken name is refused.
function RenameField({
  name,
  isTaken,
  onDone,
}: {
  name: string;
  isTaken: (next: string) => boolean;
  onDone: (next: string) => void;
}) {
  const [value, setValue] = useState(name);
  const taken = value.trim() !== "" && isTaken(value);
  const rootRef = useRef<HTMLLabelElement>(null);
  const closed = useRef(false);
  const valueRef = useRef(value);
  valueRef.current = value;

  // Saves or cancels once.
  function finish(next: string) {
    if (closed.current) return;
    closed.current = true;
    onDone(next);
  }

  // Writes the trimmed name, or cancels when it is blank/unchanged; `keepOpenIfTaken` leaves a taken name in the box.
  function commit(keepOpenIfTaken: boolean) {
    const next = valueRef.current.trim();
    if (next && isTaken(next)) {
      if (!keepOpenIfTaken) finish("");
      return;
    }
    finish(next && next !== name ? next : "");
  }

  useEffect(() => {
    function onClick(event: MouseEvent) {
      const root = rootRef.current;
      if (!root || root.contains(event.target as Node)) return;
      event.stopPropagation();
      playClickSound("soft");
      commit(false);
    }
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, [name]);

  return (
    <label ref={rootRef} className={`mp-tx mp-crow-rename${taken ? " is-taken" : ""}`}>
      <input
        autoFocus
        value={value}
        maxLength={60}
        autoComplete="off"
        spellCheck={false}
        aria-label="Collection name"
        aria-invalid={taken}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commit(true);
          }
          if (event.key === "Escape") {
            event.stopPropagation();
            finish("");
          }
        }}
      />
      {taken ? <span className="mp-crow-taken">Name taken</span> : null}
    </label>
  );
}

type CollectionModsProps = {
  collection: ModCatalog;
  open: boolean;
  installed: ReadonlySet<string>;
  onRemoveMod: (id: string, key: string) => void;
  onMoveMod: (id: string, from: number, to: number) => void;
};

// Pointer-dragged mod list of one collection, with an X on each row.
function CollectionMods({ collection, open, installed, onRemoveMod, onMoveMod }: CollectionModsProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const fromRef = useRef<number | null>(null);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [dragOver, setDragOver] = useState<number | null>(null);
  const sizeOf = ModSettingsViewMapper.instance.sizeLabel;

  // Midpoints of every row, in list order.
  function rowMids(): number[] {
    const root = listRef.current;
    if (!root) return [];
    return [...root.querySelectorAll<HTMLElement>("[data-mod-index]")].map((row) => {
      const box = row.getBoundingClientRect();
      return box.top + box.height / 2;
    });
  }

  // Starts a load-order drag on the row, not the remove button.
  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>, index: number) {
    if (!open || event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button")) return;
    event.preventDefault();
    fromRef.current = index;
    setDragFrom(index);
    setDragOver(index);
    try {
      event.currentTarget.setPointerCapture(event.pointerId);
    } catch {
      // WebView2 and tests can reject capture when the pointer id is not active.
    }
  }

  // Tracks which row the pointer is over (as an index into the collection).
  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (fromRef.current === null) return;
    setDragOver(shown[dropIndexAt(event.clientY, rowMids())] ?? null);
  }

  // Commits the new load order, or cancels if the row did not move; a row only moves within its own group.
  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const from = fromRef.current;
    fromRef.current = null;
    setDragFrom(null);
    setDragOver(null);
    if (from === null) return;
    const to = shown[dropIndexAt(event.clientY, rowMids())];
    if (to === undefined || from === to || isClient(from) !== isClient(to)) return;
    onMoveMod(collection.id, from, to);
  }

  if (collection.mods.length === 0) {
    return <div className="mp-empty-label mp-drop-empty">Empty</div>;
  }

  // Server rows first, then client-side rows; each keeps its load order. `shown` maps screen order to collection index.
  const isClient = (index: number) => collection.mods[index]?.scope === "local";
  const indices = collection.mods.map((_, index) => index);
  const groups = [
    { id: "server", label: "Server side", rows: indices.filter((index) => !isClient(index)) },
    { id: "client", label: "Client side", rows: indices.filter(isClient) },
  ].filter((group) => group.rows.length > 0);
  const shown = groups.flatMap((group) => group.rows);

  // One draggable mod row; `position` is its number within its group.
  function renderRow(index: number, position: number) {
    const mod = collection.mods[index]!;
    const key = catalogModKey(mod);
    return (
      <div
        key={key}
        data-mod-index={index}
        role="listitem"
        aria-label={`${position + 1}. ${mod.name}`}
        className={`mp-mod${open ? " menu-enter-fade" : ""}${dragFrom === index ? " is-drag" : ""}${dragOver === index && dragFrom !== index ? " is-over" : ""}`}
        style={open ? { animationDelay: `${60 + Math.min(index, 8) * 35}ms` } : undefined}
        onPointerDown={(event) => onPointerDown(event, index)}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onMouseEnter={playHoverSound}
      >
        <span className="mp-grip" aria-hidden="true" />
        <span className="mp-idx">{position + 1}</span>
        <span className="mp-thumb mp-thumb--ph" aria-hidden="true" />
        <span className="mp-mod-name">
          <b>{mod.name}</b>
          <small>{mod.version}</small>
        </span>
        {installed.has(key) ? (
          <span className="mp-mod-size">{sizeOf(mod.fileSize)}</span>
        ) : (
          <span className="mp-mod-size mp-miss">Not installed</span>
        )}
        <button
          type="button"
          className="mp-icon-btn"
          aria-label={`Remove ${mod.name}`}
          tabIndex={open ? 0 : -1}
          onMouseEnter={playHoverSound}
          onClick={() => {
            playClickSound("soft");
            onRemoveMod(collection.id, key);
          }}
        >
          <CloseIcon />
        </button>
      </div>
    );
  }

  return (
    <div
      ref={listRef}
      role="list"
      className={`mp-mod-list${dragFrom !== null ? " is-sorting" : ""}`}
    >
      {groups.map((group) => (
        <Fragment key={group.id}>
          <div className="mp-group" role="presentation">{group.label}</div>
          {group.rows.map((index, position) => renderRow(index, position))}
        </Fragment>
      ))}
    </div>
  );
}
