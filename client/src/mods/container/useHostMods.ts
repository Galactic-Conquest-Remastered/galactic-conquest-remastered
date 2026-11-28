// Host mod list source (live view or the lobby draft), edit lock, and the controller bound to it.
import { useMemo, useRef } from "react";
import { useIsHost } from "../../app/AppSession.js";
import { LocalLobbyDraft, useLobbyDraft } from "../../app/LocalLobbyDraft.js";
import { useConquestSession } from "../../net/hooks/ConquestProvider.js";
import { useCampaignView } from "../../net/hooks/useCampaignView.js";
import { HostModsController } from "../HostModsController.js";
import { cosmeticCheck } from "../catalog/catalogEntries.js";
import { ModServices } from "../ModServices.js";
import type { ModsLockedReason } from "../settings/CatalogPicker.js";
import type { ServerModEntry } from "../types.js";
import { useStoreValue } from "./hooks.js";

export type HostModsView = {
  mods: readonly ServerModEntry[];
  /** True when this player is the host and edits are allowed right now. */
  editable: boolean;
  lockedReason: ModsLockedReason | undefined;
  isHost: boolean;
  /** Present only while editable. */
  controller: HostModsController | undefined;
};

// Resolves the mod list and edit rights for host setup and the lobby.
export function useHostMods(): HostModsView {
  const view = useCampaignView();
  const session = useConquestSession();
  const isHost = useIsHost();
  const draft = useLobbyDraft();
  const hosting = useStoreValue(ModServices.instance.hosting);

  const live = view !== undefined;
  const installed = useStoreValue(ModServices.instance.installed);
  const mods: readonly ServerModEntry[] = live ? view.settings.mods : draft.mods;
  // Mods are picked in campaign settings before hosting; once the campaign server runs (lobby included) they are
  // fixed, so the IOI check at hosting time cannot be undone in the lobby. Editing waits for the installed-mod list,
  // so a collection's client-side mods are never mistaken for server mods.
  const editable = !live && installed !== null;
  const lockedReason: ModsLockedReason | undefined = live && hosting.hostingMode === "dedicated" ? "dedicated" : live ? "locked" : undefined;

  const latest = useRef({ mods, editable, session, live });
  latest.current = { mods, editable, session, live };
  const controller = useMemo(
    () =>
      new HostModsController({
        getMods: () => latest.current.mods,
        canEdit: () => latest.current.editable,
        isCosmetic: (mod) => cosmeticCheck(ModServices.instance.installed.get())(mod),
        setMods: (next) => {
          const { session: current, live: isLive } = latest.current;
          if (isLive && current) void current.commands.setMods([...next]);
          else LocalLobbyDraft.instance.patch({ mods: next });
        },
      }),
    [],
  );

  return { mods, editable, lockedReason, isHost, controller: editable ? controller : undefined };
}
