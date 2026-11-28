// CampaignSettingsScreen with the live mod list, edit lock, and catalog apply.
import { useMemo, type ComponentProps } from "react";
import { isDevMockQuery } from "../../galaxy/model/devMock.js";
import { CampaignSettingsScreen } from "../../screens/CampaignSettingsScreen.js";
import { useCampaignView } from "../../net/hooks/useCampaignView.js";
import type { ModSyncCount } from "../settings/ModSettingsViewMapper.js";
import { useHostMods } from "./useHostMods.js";

type ModProps = "mods" | "modSyncSummary" | "modsEditable" | "modsLockedReason" | "onApplyCatalog";

type SettingsWithModsProps = Omit<ComponentProps<typeof CampaignSettingsScreen>, ModProps>;

// Wraps the settings screen; ?mock=1 keeps the screen's own picker state.
export function SettingsWithMods(props: SettingsWithModsProps) {
  const view = useCampaignView();
  const hostMods = useHostMods();

  // Reports are per player, not per mod, so the roster count is shown once.
  const summary = useMemo<ModSyncCount | undefined>(() => {
    if (!view) return undefined;
    const playing = view.players.filter((player) => player.role === "player");
    return { synced: playing.filter((player) => !view.unsynced.includes(player.id)).length, total: playing.length };
  }, [view]);

  if (isDevMockQuery()) return <CampaignSettingsScreen {...props} />;

  return (
    <CampaignSettingsScreen
      {...props}
      mods={hostMods.mods}
      modSyncSummary={summary}
      modsEditable={hostMods.editable}
      modsLockedReason={hostMods.lockedReason}
      onApplyCatalog={(catalog) => hostMods.controller?.applyCatalog(catalog, props.singleplayer ?? false)}
    />
  );
}
