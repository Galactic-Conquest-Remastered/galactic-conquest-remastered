// Lobby "Your collection" list: pick which of your collections adds client mods; expand one to see its mods.
import { useState } from "react";
import { playClickSound, playHoverSound } from "../../ui/sounds.js";
import { isNexusImage } from "../browser/nexusBanner.js";
import { useLibraryMeta } from "../catalog/LibraryMetaStore.js";
import { catalogModKey, isClientMod, useModCatalogs, type ModCatalog } from "../catalog/ModCatalogStore.js";
import { PickedCollection, pickedCatalog, usePickedCollectionId } from "../catalog/PickedCollection.js";
import { useIsCosmeticMod } from "../container/hooks.js";
import type { CatalogMod } from "../types.js";
import "./CollectionTab.css";

const NONE = "none";

/** How one collection mod applies on this PC. */
type ModUse = "client" | "client-missing" | "server";

// Client mods load only when this PC has them installed as client-side mods; server mods come from the host.
function modUse(mod: CatalogMod, isCosmetic: (mod: CatalogMod) => boolean): ModUse {
  if (isCosmetic(mod)) return "client";
  return isClientMod(mod) ? "client-missing" : "server";
}

// Caption with the number of client mods that will load from a collection.
function clientCaption(count: number): string {
  return `${count} client mod${count === 1 ? "" : "s"}`;
}

// Collection rows with a pick box; the row itself expands to the collection's mods.
export function CollectionTab() {
  const catalogs = useModCatalogs();
  const pickedId = usePickedCollectionId();
  const isCosmetic = useIsCosmeticMod();
  const meta = useLibraryMeta();
  const [open, setOpen] = useState<string | null>(null);
  const selected = pickedCatalog(catalogs, pickedId)?.id ?? NONE;

  // Makes a collection (or none) this player's pick.
  function pick(id: string) {
    playClickSound("soft");
    PickedCollection.instance.set(id === NONE ? null : id);
  }

  // Thumbnail for a collection row, falling back to the one stored with the installed mod.
  function picture(mod: CatalogMod): string | undefined {
    const url = mod.pictureUrl ?? meta.get(catalogModKey(mod))?.pictureUrl;
    return isNexusImage(url) ? url : undefined;
  }

  // One collection (or the "No mods" choice) and, when open, its mods.
  function row(id: string, name: string, caption: string, catalog?: ModCatalog) {
    const isOpen = catalog !== undefined && open === id;
    return (
      <div key={id} className={`msl-cl${selected === id ? " is-sel" : ""}${isOpen ? " is-open" : ""}`}>
        <div className="msl-cl-hd" onMouseEnter={playHoverSound}>
          <button
            type="button"
            className="msl-cl-box"
            aria-pressed={selected === id}
            aria-label={`Use ${name}`}
            onClick={() => pick(id)}
          />
          <button
            type="button"
            className="msl-cl-main"
            aria-expanded={catalog ? isOpen : undefined}
            onClick={() => {
              if (!catalog) {
                pick(id);
                return;
              }
              playClickSound("soft");
              setOpen(isOpen ? null : id);
            }}
          >
            <span className="msl-cl-nm">{name}</span>
            <span className="msl-cl-sub">{caption}</span>
            {catalog ? <i className="msl-cl-chev" aria-hidden="true" /> : null}
          </button>
        </div>
        {isOpen && catalog ? (
          <ul className="msl-cl-mods">
            {catalog.mods.length === 0 ? <li className="msl-cl-empty">No mods</li> : null}
            {catalog.mods.map((mod) => {
              const use = modUse(mod, isCosmetic);
              const url = picture(mod);
              return (
                <li key={`${mod.name}\0${mod.version}`} className={`msl-cl-mod${use === "client" ? "" : " is-dim"}`}>
                  {url ? (
                    <img className="msl-th" src={url} alt="" draggable={false} loading="lazy" />
                  ) : (
                    <span className="msl-th msl-th--ph" aria-hidden="true" />
                  )}
                  <span className="msl-nmz">
                    {mod.name}
                    <small>({mod.version})</small>
                  </span>
                  {use === "client-missing" ? <span className="msl-cl-note">Not installed</span> : null}
                  <span className="msl-tag">{use === "server" ? "Server" : "Client"}</span>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    );
  }

  return (
    <div className="msl-rows">
      {row(NONE, "No mods", "Server mods only")}
      {catalogs.map((catalog) =>
        row(catalog.id, catalog.name, clientCaption(catalog.mods.filter(isCosmetic).length), catalog),
      )}
    </div>
  );
}
