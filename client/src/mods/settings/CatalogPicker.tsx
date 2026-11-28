// Campaign settings Mods tab: pick one mod collection for the match, and the focused collection's detail.
import { useMemo } from "react";
import { ScrollFadeBox } from "../../ui/ScrollFadeBox.js";
import { playClickSound, playHoverSound } from "../../ui/sounds.js";
import { isNexusImage } from "../browser/nexusBanner.js";
import type { IsCosmeticMod } from "../catalog/catalogEntries.js";
import {
  catalogBytes,
  isClientMod,
  isUnlinkedMod,
  sameModList,
  campaignMods,
  type ModCatalog,
} from "../catalog/ModCatalogStore.js";
import { pickedCatalog } from "../catalog/PickedCollection.js";
import { NexusLinkButton } from "../link/NexusLinkDialog.js";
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
  singleplayer = false,
): ModCatalog | undefined {
  const picked = pickedCatalog(catalogs, pickedId);
  return picked && sameModList(campaignMods(picked.mods, isCosmetic, singleplayer), mods) ? picked : undefined;
}

/** Default focus key for the current campaign mod selection. */
export function catalogFocusForMods(
  mods: readonly ServerModEntry[],
  catalogs: readonly ModCatalog[],
  pickedId: string | null,
  isCosmetic?: IsCosmeticMod,
  singleplayer = false,
): string {
  const active = activeCatalog(catalogs, mods, pickedId, isCosmetic, singleplayer);
  if (active) return catalogFocusKey(active.id);
  return mods.length === 0 ? CATALOG_NONE : CATALOG_CUSTOM;
}

const LOCKED_COPY: Record<ModsLockedReason, string> = {
  dedicated: "Mods are set by the dedicated server",
  locked: "Mods are set when the campaign is hosted",
};

export type CatalogPickerProps = {
  catalogs: readonly ModCatalog[];
  /** The campaign's current mod list. */
  mods: readonly ServerModEntry[];
  /** This player's picked collection id (local only). */
  pickedId: string | null;
  /** Cosmetic mods a collection leaves out of the synced list. */
  isCosmetic?: IsCosmeticMod;
  /** Singleplayer campaigns keep mods without a Nexus link. */
  singleplayer?: boolean;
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
  singleplayer = false,
  editable,
  lockedReason,
  focusKey,
  onFocusKey,
  onApply,
}: CatalogPickerProps) {
  const active = useMemo(
    () => activeCatalog(catalogs, mods, pickedId, isCosmetic, singleplayer),
    [catalogs, mods, pickedId, isCosmetic, singleplayer],
  );
  const custom = mods.length > 0 && !active;

  // One selectable row.
  function row(key: string, label: string, sub: string, selected: boolean, apply: (() => void) | null) {
    return (
      <button
        key={key}
        type="button"
        className={`cp-row${focusKey === key ? " is-foc" : ""}${selected ? " is-sel" : ""}`}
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
        <span className="cp-name">{label}</span>
        <span className="cp-sub">{sub}</span>
      </button>
    );
  }

  return (
    <>
      <div className="cs-sec">Mod collection</div>
      {!editable && lockedReason ? <p className="cp-note">{LOCKED_COPY[lockedReason]}</p> : null}
      {row(CATALOG_NONE, "No mods", "Stock game", mods.length === 0 && !active, () => onApply(null))}
      {custom ? row(CATALOG_CUSTOM, "Current list", caption(mods), true, null) : null}
      {catalogs.map((catalog) =>
        row(
          catalogFocusKey(catalog.id),
          catalog.name,
          caption(catalog.mods),
          active?.id === catalog.id,
          () => onApply(catalog),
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
  /** Singleplayer loads mods without a Nexus link, so those rows are not grayed. */
  singleplayer?: boolean;
};

// Right-column detail for the focused catalog row, mirroring the root Mods collection list.
export function CatalogDetail({ catalogs, mods, focusKey, syncSummary, isCosmetic, singleplayer = false }: CatalogDetailProps) {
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

  return (
    <div className="cp-det">
      <div className="cs-aur">{shown.title}</div>
      <h2>{shown.title}</h2>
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
                singleplayer={singleplayer}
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
  singleplayer: boolean;
};

// One collection mod; client mods, and in multiplayer server mods without a Nexus link, are gray (the latter with Add link).
function DetailRow({ mod, index, isCosmetic, singleplayer }: DetailRowProps) {
  const unlinked = !singleplayer && isUnlinkedMod(mod, isCosmetic);
  const dim = unlinked || isClientMod(mod, isCosmetic);
  return (
    <li className={`cp-mod${dim ? " is-dim" : ""}`}>
      <span className="cp-idx">{index + 1}</span>
      {isNexusImage(mod.pictureUrl) ? (
        <img className="cp-thumb" src={mod.pictureUrl} alt="" draggable={false} loading="lazy" />
      ) : (
        <span className="cp-thumb cp-thumb--ph" aria-hidden="true" />
      )}
      <span className="cp-mod-name">
        <b>{mod.name}</b>
        <small>{mod.version}</small>
        {unlinked ? <small className="cp-nolink">No Nexus link, not synced</small> : null}
      </span>
      {unlinked ? <NexusLinkButton mod={mod} /> : null}
      <span className="cp-mod-size">{mod.fileSize ? ModSettingsViewMapper.instance.sizeLabel(mod.fileSize) : "—"}</span>
    </li>
  );
}
