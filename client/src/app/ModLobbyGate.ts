// Decides whether a joiner entering a running campaign waits in the lobby: for mods, or to pick a side.
import type { CampaignView } from "../net/wire/view.js";
import { ModServices } from "../mods/ModServices.js";

/** True when the campaign has mods that neither the server's unsynced list nor this PC shows as synced. */
export function joinerWaitsForMods(view: CampaignView): boolean {
  const mods = view.settings.mods;
  if (mods.length === 0) return false;
  const me = view.you?.id;
  if (me !== undefined && !view.unsynced.includes(me)) return false;
  return !ModServices.instance.coordinator.isSyncedTo(mods);
}

/** True when a joiner must stay in the lobby: mods still missing, or a playing seat that has not picked a side. */
export function joinerNeedsLobby(view: CampaignView): boolean {
  return joinerWaitsForMods(view) || (view.you?.role === "player" && view.you.side === null);
}
