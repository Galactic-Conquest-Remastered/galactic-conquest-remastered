// Starts a fresh campaign draft on the collection set as default on the Mods page.
import { LocalLobbyDraft } from "../app/LocalLobbyDraft.js";
import { cosmeticCheck } from "./catalog/catalogEntries.js";
import { DefaultCollection } from "./catalog/DefaultCollection.js";
import { ModCatalogStore, type ModCatalog } from "./catalog/ModCatalogStore.js";
import { PickedCollection, pickedCatalog } from "./catalog/PickedCollection.js";
import { HostModsController } from "./HostModsController.js";
import { ModServices } from "./ModServices.js";

/** The default collection among the saved ones; undefined when none is set or it was deleted. */
export function defaultCatalog(): ModCatalog | undefined {
  return pickedCatalog(ModCatalogStore.instance.get(), DefaultCollection.instance.get());
}

/** Puts the default collection on the lobby draft and makes it this player's pick; does nothing without one. */
export function applyDefaultCollectionToDraft(): void {
  const preset = defaultCatalog();
  if (!preset) return;
  PickedCollection.instance.set(preset.id);
  new HostModsController({
    getMods: () => LocalLobbyDraft.instance.getSnapshot().mods,
    setMods: (mods) => LocalLobbyDraft.instance.patch({ mods }),
    canEdit: () => true,
    isCosmetic: cosmeticCheck(ModServices.instance.installed.get()),
  }).applyCatalog(preset);
}
