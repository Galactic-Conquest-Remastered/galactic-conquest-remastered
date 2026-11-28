// LobbyScreen with live mod sync, and the joiner's View mods, Sync mods, and collection dialogs.
import { useEffect, useMemo, useState, type ComponentProps } from "react";
import { isDevMockQuery } from "../../galaxy/model/devMock.js";
import { LobbyScreen, type LobbyModSyncConfig } from "../../screens/LobbyScreen.js";
import { useConquestSession } from "../../net/hooks/ConquestProvider.js";
import { useCampaignView } from "../../net/hooks/useCampaignView.js";
import { useConquestStatus } from "../../net/hooks/useConquestStatus.js";
import { devJoinLobbyModSyncFixture } from "../lobby/devModSyncFixture.js";
import { CollectionDialog } from "../lobby/CollectionDialog.js";
import { SyncModsDialog } from "../lobby/SyncModsDialog.js";
import { ViewModsDialog } from "../lobby/ViewModsDialog.js";
import { modKey } from "../lobby/ModSyncLobbyViewMapper.js";
import { modListKey } from "../ModSyncCoordinator.js";
import { ModServices } from "../ModServices.js";
import type { ServerModEntry, SyncState } from "../types.js";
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
  const account = useStoreValue(services.account);
  const accountChecked = useStoreValue(services.accountChecked);
  const [dialog, setDialog] = useState<OpenDialog>(devDialog);
  // The list (per session) the Sync mods dialog already opened for by itself.
  const [autoShown, setAutoShown] = useState<{ session: object; listKey: string } | null>(null);

  const serverMods = view?.settings.mods;
  const joiner = !isDevMockQuery() && !hostMods.isHost && !seatIsHost && session !== null;

  const modSync = useMemo<LobbyModSyncConfig | undefined>(() => {
    // DEV: the mock join lobby shows the fixture list with the joiner's dialogs.
    if (import.meta.env.DEV && isDevMockQuery() && !hostMods.isHost && isJoinLobbyPreview()) {
      return {
        ...devJoinLobbyModSyncFixture(),
        onSyncMods: () => setDialog("sync"),
        onPickCollection: () => setDialog("collection"),
        onViewMods: () => setDialog("view"),
      };
    }
    // DEV: the mock host lobby shows the fixture list with the host's View mods only.
    if (import.meta.env.DEV && isDevMockQuery() && !isJoinLobbyPreview()) {
      return { ...devJoinLobbyModSyncFixture(), onViewMods: () => setDialog("view") };
    }
    if (isDevMockQuery() || !serverMods) return undefined;
    return {
      serverMods,
      syncStates: states,
      ...(joiner
        ? {
            onSyncMods: () => setDialog("sync"),
            onPickCollection: () => setDialog("collection"),
            onViewMods: () => setDialog("view"),
          }
        : { onViewMods: () => setDialog("view") }),
    };
  }, [serverMods, states, joiner, hostMods.isHost]);

  // A joiner who still needs mods gets the Sync mods dialog once per list and session.
  const listKey = serverMods ? modListKey(serverMods) : "";
  const missing = joiner && serverMods !== undefined && needsDownload(serverMods, states);
  useEffect(() => {
    if (!missing || !session) return;
    if (autoShown?.session === session && autoShown.listKey === listKey) return;
    setAutoShown({ session, listKey });
    setDialog("sync");
  }, [missing, session, listKey, autoShown]);

  const devFixture = useMemo(
    () => ((dialog === "sync" || dialog === "view") && isDevMockQuery() ? devJoinLobbyModSyncFixture() : null),
    [dialog],
  );
  const syncMods = serverMods ?? devFixture?.serverMods ?? [];
  const syncStates = devFixture?.syncStates ?? states;

  return (
    <>
      <LobbyScreen {...props} modSync={modSync} covered={dialog !== null} />
      {dialog === "sync" ? (
        <SyncModsDialog
          mods={syncMods}
          states={syncStates}
          accountChecked={accountChecked || isDevMockQuery()}
          signedIn={account !== null || devSignedIn()}
          onSignIn={() => services.signIn(true)}
          onDownload={(mod) => services.coordinator.download(mod)}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === "collection" ? <CollectionDialog onClose={() => setDialog(null)} /> : null}
      {dialog === "view" ? <ViewModsDialog mods={syncMods} onClose={() => setDialog(null)} /> : null}
    </>
  );
}

// True once the states cover this list and at least one mod is not installed yet.
function needsDownload(mods: readonly ServerModEntry[], states: readonly SyncState[]): boolean {
  const byKey = new Map(states.map((s) => [modKey(s.name, s.version), s.status] as const));
  if (states.length !== mods.length || mods.some((m) => !byKey.has(modKey(m.name, m.version)))) return false;
  return mods.some((m) => byKey.get(modKey(m.name, m.version)) !== "synced");
}

// DEV: ?screen=join-lobby&mock=1&sync (or &collection, &viewmods) opens that dialog over the mock lobby.
function devDialog(): OpenDialog {
  if (!import.meta.env.DEV || !isDevMockQuery()) return null;
  const params = new URLSearchParams(window.location.search);
  if (params.has("sync")) return "sync";
  if (params.has("viewmods")) return "view";
  return params.has("collection") ? "collection" : null;
}

// DEV: &nexus=signed-out previews the dialog's sign-in step; every other mock is signed in.
function devSignedIn(): boolean {
  if (!import.meta.env.DEV || !isDevMockQuery()) return false;
  return new URLSearchParams(window.location.search).get("nexus") !== "signed-out";
}

// DEV: true on the ?screen=join-lobby preview.
function isJoinLobbyPreview(): boolean {
  return new URLSearchParams(window.location.search).get("screen") === "join-lobby";
}
