// Sample server mods + sync state for DEV lobby previews.
import type { ServerModEntry, SyncState } from "../types.js";

const mb = (n: number) => n * 1024 * 1024;

/** Fixture for the join-lobby mod sync mock: five mods missing (the second a pack with parts missing), five downloaded. */
export function devJoinLobbyModSyncFixture(): { serverMods: ServerModEntry[]; syncStates: SyncState[] } {
  const serverMods: ServerModEntry[] = [
    { name: "Starfighter Overhaul", version: "1.2.0", fileSize: mb(420) },
    { name: "Endor Night Cycle", version: "2.0", fileSize: mb(64) },
    { name: "Better Reinforcements", version: "1.1", fileSize: mb(31) },
    { name: "Imperial Officer Voices", version: "1.0", fileSize: mb(96) },
    { name: "Hoth Snow Overhaul", version: "3.1", fileSize: mb(73) },
    { name: "Rebalanced Heroes", version: "2.3.1", fileSize: mb(18) },
    { name: "4K Planet Skyboxes", version: "1.0", fileSize: mb(220) },
    { name: "Blaster Bolt Colors", version: "1.4", fileSize: mb(2) },
    { name: "Better Ion Cannons", version: "1.0", fileSize: mb(11) },
    { name: "Yavin Hangar Lights", version: "1.2", fileSize: mb(9) },
  ];
  const syncStates: SyncState[] = serverMods.map((mod, index) => ({
    name: mod.name,
    version: mod.version,
    status: index < 5 ? "missing" : "synced",
    ...(index === 1 ? { incomplete: true } : {}),
  }));
  return { serverMods, syncStates };
}
