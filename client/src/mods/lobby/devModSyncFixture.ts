// Sample server mods + sync state for DEV lobby previews.
import type { ServerModEntry, SyncState } from "../types.js";

/** Fixture for the join-lobby mod sync mock. */
export function devJoinLobbyModSyncFixture(): {
  serverMods: ServerModEntry[];
  syncStates: SyncState[];
  speedBytesPerSec: number;
} {
  const serverMods: ServerModEntry[] = [
    { name: "Starfighter Overhaul", version: "1.2.0", fileSize: 420 * 1024 * 1024, nexusModId: 1, nexusFileId: 10 },
    { name: "Endor Night Cycle", version: "2.0", fileSize: 64 * 1024 * 1024, nexusModId: 2, nexusFileId: 20 },
    { name: "Better Reinforcements", version: "1.1", fileSize: 31 * 1024 * 1024, nexusModId: 3, nexusFileId: 30 },
    { name: "Imperial Officer Voices", version: "1.0", fileSize: 96 * 1024 * 1024, nexusModId: 4, nexusFileId: 40 },
    { name: "Hoth Snow Overhaul", version: "3.1", fileSize: 73 * 1024 * 1024, nexusModId: 5, nexusFileId: 50 },
    { name: "Rebalanced Heroes", version: "2.3.1", fileSize: 18 * 1024 * 1024, nexusModId: 6, nexusFileId: 60 },
    { name: "4K Planet Skyboxes", version: "1.0", fileSize: 220 * 1024 * 1024, nexusModId: 7, nexusFileId: 70 },
    { name: "Blaster Bolt Colors", version: "1.4", fileSize: 2 * 1024 * 1024, nexusModId: 8, nexusFileId: 80 },
    { name: "Better Ion Cannons", version: "1.0", fileSize: 11 * 1024 * 1024, nexusModId: 9, nexusFileId: 90 },
    { name: "Yavin Hangar Lights", version: "1.2", fileSize: 9 * 1024 * 1024, nexusModId: 10, nexusFileId: 100 },
  ];
  const syncStates: SyncState[] = [
    { name: "Starfighter Overhaul", version: "1.2.0", status: "downloading", progress: 0.62 },
    { name: "Endor Night Cycle", version: "2.0", status: "downloading", progress: 0.18 },
    { name: "Better Reinforcements", version: "1.1", status: "missing" },
    { name: "Imperial Officer Voices", version: "1.0", status: "missing" },
    { name: "Hoth Snow Overhaul", version: "3.1", status: "missing" },
    { name: "Rebalanced Heroes", version: "2.3.1", status: "synced" },
    { name: "4K Planet Skyboxes", version: "1.0", status: "synced" },
    { name: "Blaster Bolt Colors", version: "1.4", status: "synced" },
    { name: "Better Ion Cannons", version: "1.0", status: "synced" },
    { name: "Yavin Hangar Lights", version: "1.2", status: "synced" },
  ];
  return { serverMods, syncStates, speedBytesPerSec: 6.2 * 1024 * 1024 };
}
