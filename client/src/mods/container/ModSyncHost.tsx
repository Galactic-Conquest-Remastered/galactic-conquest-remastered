// Feeds the live campaign mod list and hosting facts into the sync coordinator.
import { useEffect } from "react";
import { ConquestApi } from "../../net/ConquestApi.js";
import { useConquestSession } from "../../net/hooks/ConquestProvider.js";
import { useCampaignView } from "../../net/hooks/useCampaignView.js";
import { useConquestStatus } from "../../net/hooks/useConquestStatus.js";
import { isDevMockQuery } from "../../galaxy/model/devMock.js";
import { ModServices } from "../ModServices.js";

// Mounted once under the conquest provider; renders nothing.
export function ModSyncHost() {
  const services = ModServices.instance;
  const session = useConquestSession();
  const view = useCampaignView();
  const { playerID } = useConquestStatus();
  const mods = view?.settings.mods;
  const modsSig = JSON.stringify(mods ?? null);
  const reported = view?.players.find((player) => player.id === playerID)?.modSync != null;

  // Reports go out as reportModSync commands, in any phase (players can still be syncing after the start).
  useEffect(() => {
    if (!session || isDevMockQuery()) return;
    services.coordinator.setReporter((report) => {
      // The server rejects stale totals; the next list change reports again.
      void session.commands.reportModSync(report);
    });
    return () => services.coordinator.setReporter(null);
  }, [session, services]);

  // Follows the server list; re-sends the report when the server cleared ours.
  useEffect(() => {
    if (!session || !mods) return;
    void services.coordinator.setServerMods(mods, !reported);
    // modsSig stands in for the list contents.
  }, [session, modsSig, reported, services]); // eslint-disable-line react-hooks/exhaustive-deps

  // Hosting mode and the edit lock come from the campaign info once per session; mods stay locked until it answers.
  useEffect(() => {
    if (!session || isDevMockQuery()) return;
    services.resetHosting();
    const seat = session.seat();
    if (!seat) return;
    let cancelled = false;
    void ConquestApi.forOrigin(seat.origin)
      .info(seat.matchID)
      .then((info) => {
        if (!cancelled && info.isOk) {
          services.hosting.set({
            hostingMode: info.value.hostingMode,
            modsEditable: info.value.modsEditable,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [session, services]);

  useEffect(() => {
    void services.loadAccount();
    void services.loadCategories();
  }, [services]);

  return null;
}
