// The launch list for this machine: synced campaign mods, this player's picked cosmetics, and the matchup EraLock.
import type { CampaignView } from "../net/wire/view.js";
import { cosmeticCheck } from "./catalog/catalogEntries.js";
import { ModCatalogStore } from "./catalog/ModCatalogStore.js";
import { PickedCollection, pickedCatalog } from "./catalog/PickedCollection.js";
import { launchModList, playerLaunchMods } from "./launchMods.js";
import { ModServices } from "./ModServices.js";
import type { ModIdentity } from "./types.js";

/** Mods this client loads for a campaign's match. */
export function localLaunchModList(view: CampaignView | undefined): ModIdentity[] {
  const picked = pickedCatalog(ModCatalogStore.instance.get(), PickedCollection.instance.get());
  const isCosmetic = cosmeticCheck(ModServices.instance.installed.get());
  return launchModList(
    playerLaunchMods(view?.settings.mods ?? [], picked, isCosmetic),
    view?.factions,
    view?.settings.expandedMaps ?? false,
  );
}

/** The client-side mods this PC loads on top of the campaign's; nobody else is asked for them. */
export function localClientMods(view: CampaignView | undefined): ModIdentity[] {
  const isCosmetic = cosmeticCheck(ModServices.instance.installed.get());
  return localLaunchModList(view).filter(isCosmetic);
}
