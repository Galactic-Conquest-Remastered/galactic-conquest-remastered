// LobbyScreen with live mod sync, the joiner's Sync mods and collection dialogs, and the host's View mods list.
import { useMemo, useState, type ComponentProps } from "react";
import { isDevMockQuery } from "../../galaxy/model/devMock.js";
import { LobbyScreen, type LobbyModSyncConfig } from "../../screens/LobbyScreen.js";
import { useConquestSession } from "../../net/hooks/ConquestProvider.js";
import { useCampaignView } from "../../net/hooks/useCampaignView.js";
import { useConquestStatus } from "../../net/hooks/useConquestStatus.js";
import { devJoinLobbyModSyncFixture } from "../lobby/devModSyncFixture.js";
import { CollectionDialog } from "../lobby/CollectionDialog.js";
import { SyncModsDialog } from "../lobby/SyncModsDialog.js";
import { ViewModsDialog } from "../lobby/ViewModsDialog.js";
import { ModServices } from "../ModServices.js";
import { localClientMods } from "../localLaunchMods.js";
import { openNexusMods } from "../nexusMods.js";
import { useStoreValue, useSyncStates } from "./hooks.js";
import { useHostMods } from "./useHostMods.js";

type LobbyWithModsProps = Omit<ComponentProps<typeof LobbyScreen>, "modSync">;

type OpenDialog = "sync" | "collection" | "view" | null;

// Wraps the lobby; ?mock=1 keeps the screen's own dev fixtures.
export function LobbyWithMods(props: LobbyWithModsProps) {
  const services = ModServices.instance;
  const view = useCampaignView();
  const session = useConquestSession();
  const hostMods = useHostMods();
  // The server's host flag: a host who came in through the join dialog's I'm hosting tab has the joiner app role.
  const { isHost: seatIsHost } = useConquestStatus();
  const states = useSyncStates();
  const importing = useStoreValue(services.importing);
  const library = useStoreValue(services.installed);
  const [dialog, setDialog] = useState<OpenDialog>(devDialog);

  const serverMods = view?.settings.mods;
  const joiner = !isDevMockQuery() && !hostMods.isHost && !seatIsHost && session !== null;

  const modSync = useMemo<LobbyModSyncConfig | undefined>(() => {
    // DEV: the mock join lobby shows the fixture list with the joiner's buttons; the mock host lobby shows the count.
    if (import.meta.env.DEV && isDevMockQuery()) {
      const fixture = devJoinLobbyModSyncFixture();
      if (hostMods.isHost || !isJoinLobbyPreview()) return { ...fixture, onViewMods: () => setDialog("view") };
      return { ...fixture, onSyncMods: () => setDialog("sync"), onPickCollection: () => setDialog("collection") };
    }
    if (!serverMods) return undefined;
    return {
      serverMods,
      syncStates: states,
      ...(joiner
        ? { onSyncMods: () => setDialog("sync"), onPickCollection: () => setDialog("collection") }
        : { onViewMods: () => setDialog("view") }),
    };
  }, [serverMods, states, joiner, hostMods.isHost]);

  const devFixture = useMemo(() => (dialog === "sync" && isDevMockQuery() ? devJoinLobbyModSyncFixture() : null), [dialog]);
  const syncMods = serverMods ?? devFixture?.serverMods ?? [];
  const syncStates = devFixture?.syncStates ?? states;

  return (
    <>
      <LobbyScreen {...props} modSync={modSync} covered={dialog !== null} />
      {dialog === "sync" ? (
        <SyncModsDialog
          mods={syncMods}
          states={syncStates}
          library={library ?? []}
          importing={importing}
          onImport={() => services.pickAndImport()}
          onOpenNexus={() => void openNexusMods()}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === "collection" ? <CollectionDialog onClose={() => setDialog(null)} /> : null}
      {dialog === "view" ? (
        <ViewModsDialog mods={modSync?.serverMods ?? []} clientMods={localClientMods(view)} onClose={() => setDialog(null)} />
      ) : null}
    </>
  );
}

// DEV: ?screen=join-lobby&mock=1&sync (or &collection) opens that dialog over the mock lobby.
function devDialog(): OpenDialog {
  if (!import.meta.env.DEV || !isDevMockQuery()) return null;
  const params = new URLSearchParams(window.location.search);
  if (params.has("sync")) return "sync";
  return params.has("collection") ? "collection" : null;
}

// DEV: true on the ?screen=join-lobby preview.
function isJoinLobbyPreview(): boolean {
  return new URLSearchParams(window.location.search).get("screen") === "join-lobby";
}
