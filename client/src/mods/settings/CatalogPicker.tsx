// Campaign settings Mods tab: pick one mod collection for the match, and the focused collection's detail.
import { useMemo } from "react";
import { ScrollFadeBox } from "../../ui/ScrollFadeBox.js";
import { playClickSound, playHoverSound } from "../../ui/sounds.js";
import type { IsCosmeticMod } from "../catalog/catalogEntries.js";
import {
  catalogBytes,
  catalogModKey,
  isClientMod,
  sameModList,
  campaignMods,
  type ModCatalog,
} from "../catalog/ModCatalogStore.js";
import { pickedCatalog } from "../catalog/PickedCollection.js";
import type { CatalogMod, ServerModEntry } from "../types.js";
import { ModSettingsViewMapper, type ModSyncCount } from "./ModSettingsViewMapper.js";
import "./CatalogPicker.css";

export type ModsLockedReason = "dedicated" | "locked";

/** Focus key for the "no mods" row. */
export const CATALOG_NONE = "cat:none";
/** Focus key for the current list when it matches no catalog. */
export const CATALOG_CUSTOM = "cat:custom";

/** Focus key of one catalog row. */
export function catalogFocusKey(id: string): string {
  return `cat:${id}`;
}

/** The picked collection when its campaign part is the campaign list; undefined for no pick or a stale one. */
export function activeCatalog(
  catalogs: readonly ModCatalog[],
  mods: readonly ServerModEntry[],
  pickedId: string | null,
  isCosmetic?: IsCosmeticMod,
): ModCatalog | undefined {
  const picked = pickedCatalog(catalogs, pickedId);
  return picked && sameModList(campaignMods(picked.mods, isCosmetic), mods) ? picked : undefined;
}

/** The collection whose campaign part is `mods`: the picked one first, then the first saved one; undefined when none matches. */
export function catalogForMods(
  catalogs: readonly ModCatalog[],
  mods: readonly ServerModEntry[],
  pickedId: string | null,
  isCosmetic?: IsCosmeticMod,
): ModCatalog | undefined {
  return (
    activeCatalog(catalogs, mods, pickedId, isCosmetic) ??
    catalogs.find((catalog) => sameModList(campaignMods(catalog.mods, isCosmetic), mods))
  );
}

/** Default focus key for the current campaign mod selection. */
export function catalogFocusForMods(
  mods: readonly ServerModEntry[],
  catalogs: readonly ModCatalog[],
  pickedId: string | null,
  isCosmetic?: IsCosmeticMod,
): string {
  const active = activeCatalog(catalogs, mods, pickedId, isCosmetic);
  if (active) return catalogFocusKey(active.id);
  return mods.length === 0 ? CATALOG_NONE : CATALOG_CUSTOM;
}

const LOCKED_COPY: Record<ModsLockedReason, string> = {
  dedicated: "Mods are set by the dedicated server",
  locked: "Mods are set when the campaign is hosted",
};

/** Counts mods in `mods` missing from the installed library; 0 when `installed` has not loaded yet. */
export function missingModCount(
  mods: readonly CatalogMod[],
  installed?: ReadonlySet<string>,
): number {
  if (!installed) return 0;
  let missing = 0;
  for (const mod of mods) {
    if (!installed.has(catalogModKey(mod))) missing += 1;
  }
  return missing;
}

// Small red warning triangle for collections with uninstalled mods.
function WarningTriangleIcon({ title }: { title: string }) {
  return (
    <svg
      className="cp-warn-icon"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.2"
      strokeLinecap="round"
      strokeLinejoin="round"
      role="img"
      aria-label={title}
    >
      <title>{title}</title>
      <path d="M12 3 2.5 20h19L12 3Z" />
      <path d="M12 9v5" />
      <circle cx="12" cy="17.2" r="0.7" fill="currentColor" stroke="none" />
    </svg>
  );
}

export type CatalogPickerProps = {
  catalogs: readonly ModCatalog[];
  /** The campaign's current mod list. */
  mods: readonly ServerModEntry[];
  /** This player's picked collection id (local only). */
  pickedId: string | null;
  /** Cosmetic mods a collection leaves out of the synced list. */
  isCosmetic?: IsCosmeticMod;
  /** Keys (`catalogModKey`) of installed mods on this PC; undefined while loading. */
  installed?: ReadonlySet<string>;
  editable: boolean;
  lockedReason?: ModsLockedReason;
  focusKey: string;
  onFocusKey: (key: string) => void;
  /** Applies a collection, or null for no mods. */
  onApply: (catalog: ModCatalog | null) => void;
};

// Mod count and size caption for one list.
function caption(mods: readonly CatalogMod[]): string {
  const size = ModSettingsViewMapper.instance.sizeLabel(catalogBytes(mods));
  const count = `${mods.length} mod${mods.length === 1 ? "" : "s"}`;
  return size === "—" ? count : `${count} · ${size}`;
}

// Collection rows for the settings centre column.
export function CatalogPicker({
  catalogs,
  mods,
  pickedId,
  isCosmetic,
  installed,
  editable,
  lockedReason,
  focusKey,
  onFocusKey,
  onApply,
}: CatalogPickerProps) {
  const active = useMemo(
    () => activeCatalog(catalogs, mods, pickedId, isCosmetic),
    [catalogs, mods, pickedId, isCosmetic],
  );
  const custom = mods.length > 0 && !active;

  // One selectable row.
  function row(
    key: string,
    label: string,
    sub: string,
    selected: boolean,
    apply: (() => void) | null,
    missing = 0,
  ) {
    const warnTitle = missing > 0 ? `${missing} mod${missing === 1 ? "" : "s"} not installed` : null;
    return (
      <button
        key={key}
        type="button"
        className={`cp-row${focusKey === key ? " is-foc" : ""}${selected ? " is-sel" : ""}${missing > 0 ? " is-miss" : ""}`}
        aria-pressed={selected}
        disabled={!editable && !selected}
        onMouseEnter={() => {
          playHoverSound();
          onFocusKey(key);
        }}
        onFocus={() => onFocusKey(key)}
        onClick={() => {
          if (!editable || !apply) return;
          playClickSound("soft");
          apply();
        }}
      >
        <span className="cp-box" aria-hidden="true" />
        <span className="cp-name-wrap">
          <span className="cp-name">{label}</span>
          {warnTitle ? <WarningTriangleIcon title={warnTitle} /> : null}
        </span>
        <span className="cp-sub">{sub}</span>
      </button>
    );
  }

  return (
    <>
      <div className="cs-sec">Mod collection</div>
      {!editable && lockedReason ? <p className="cp-note">{LOCKED_COPY[lockedReason]}</p> : null}
      {row(CATALOG_NONE, "No mods", "Stock game", mods.length === 0 && !active, () => onApply(null))}
      {custom ? row(CATALOG_CUSTOM, "Current list", caption(mods), true, null, missingModCount(mods, installed)) : null}
      {catalogs.map((catalog) =>
        row(
          catalogFocusKey(catalog.id),
          catalog.name,
          caption(catalog.mods),
          active?.id === catalog.id,
          () => onApply(catalog),
          missingModCount(catalog.mods, installed),
        ),
      )}
    </>
  );
}

export type CatalogDetailProps = {
  catalogs: readonly ModCatalog[];
  mods: readonly ServerModEntry[];
  focusKey: string;
  /** Roster-wide synced count (lobby only). */
  syncSummary?: ModSyncCount;
  /** Cosmetic mods on this PC; shown gray with the other rows that do not sync. */
  isCosmetic?: IsCosmeticMod;
  /** Keys (`catalogModKey`) of installed mods on this PC; undefined while loading. */
  installed?: ReadonlySet<string>;
};

// Right-column detail for the focused catalog row, mirroring the root Mods collection list.
export function CatalogDetail({ catalogs, mods, focusKey, syncSummary, isCosmetic, installed }: CatalogDetailProps) {
  const mapper = ModSettingsViewMapper.instance;
  const shown =
    focusKey === CATALOG_NONE
      ? { title: "No mods", list: [] as readonly CatalogMod[] }
      : focusKey === CATALOG_CUSTOM
        ? { title: "Current list", list: mods as readonly CatalogMod[] }
        : (() => {
            const catalog = catalogs.find((c) => catalogFocusKey(c.id) === focusKey);
            return catalog ? { title: catalog.name, list: catalog.mods } : null;
          })();
  if (!shown) return null;
  const sync = mapper.syncCountLabel(syncSummary);
  const missing = missingModCount(shown.list, installed);

  return (
    <div className="cp-det">
      <div className="cs-aur">{shown.title}</div>
      <h2>{shown.title}</h2>
      {missing > 0 ? (
        <div className="cs-help-warn">
          {missing} mod{missing === 1 ? "" : "s"} not installed
        </div>
      ) : null}
      <div className="cs-hk">
        <div>
          <span>Mods</span>
          {shown.list.length}
        </div>
        <div>
          <span>Size</span>
          {mapper.sizeLabel(catalogBytes(shown.list))}
        </div>
        {sync ? (
          <div>
            <span>Lobby synced</span>
            {sync.replace(" / ", " of ")}
          </div>
        ) : null}
      </div>
      {shown.list.length > 0 ? (
        <ScrollFadeBox className="cp-list-scroll">
          <ol className="cp-list">
            {shown.list.map((mod, index) => (
              <DetailRow
                key={`${mod.name}\0${mod.version}`}
                mod={mod}
                index={index}
                isCosmetic={isCosmetic}
                missing={installed ? !installed.has(catalogModKey(mod)) : false}
              />
            ))}
          </ol>
        </ScrollFadeBox>
      ) : null}
    </div>
  );
}

type DetailRowProps = {
  mod: CatalogMod;
  index: number;
  isCosmetic?: IsCosmeticMod;
  missing: boolean;
};

// One collection mod; client mods are gray (they never sync), uninstalled mods show a red label.
function DetailRow({ mod, index, isCosmetic, missing }: DetailRowProps) {
  const dim = isClientMod(mod, isCosmetic);
  return (
    <li className={`cp-mod${dim ? " is-dim" : ""}${missing ? " is-miss" : ""}`}>
      <span className="cp-idx">{index + 1}</span>
      <span className="cp-thumb cp-thumb--ph" aria-hidden="true" />
      <span className="cp-mod-name">
        <b>{mod.name}</b>
        <small>{mod.version}</small>
      </span>
      <span className="cp-mod-size">
        {missing
          ? "Not installed"
          : mod.fileSize
            ? ModSettingsViewMapper.instance.sizeLabel(mod.fileSize)
            : "—"}
      </span>
    </li>
  );
}
