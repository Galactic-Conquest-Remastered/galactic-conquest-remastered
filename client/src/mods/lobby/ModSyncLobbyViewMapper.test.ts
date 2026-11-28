// Lobby server mod rows: per-row progress, thumbnails, and the byte-weighted total.
import { describe, expect, it } from "vitest";
import { ModSyncLobbyViewMapper } from "./ModSyncLobbyViewMapper.js";
import type { ServerModEntry, SyncState } from "../types.js";

const mb = (n: number) => n * 1024 * 1024;
const mod = (name: string, size: number, pictureUrl?: string): ServerModEntry => ({
  name,
  version: "1",
  fileSize: mb(size),
  nexusModId: 1,
  nexusFileId: 1,
  ...(pictureUrl ? { pictureUrl } : {}),
});

describe("ModSyncLobbyViewMapper", () => {
  it("weights total progress by size and gives every row a bar", () => {
    const serverMods = [mod("Big", 300), mod("Small", 100, "https://staticdelivery.nexusmods.com/a.jpg")];
    const syncStates: SyncState[] = [
      { name: "Big", version: "1", status: "downloading", progress: 0.5 },
      { name: "Small", version: "1", status: "synced" },
    ];
    const view = ModSyncLobbyViewMapper.instance.build({ serverMods, syncStates });
    expect(view.totalPercentLabel).toBe("62%");
    const big = view.rows.find((row) => row.name === "Big")!;
    const small = view.rows.find((row) => row.name === "Small")!;
    expect(big.barProgress).toBe(0.5);
    expect(small.barProgress).toBe(1);
    expect(small.statusLabel).toBe("Synced");
    expect(small.pictureUrl).toBe("https://staticdelivery.nexusmods.com/a.jpg");
    expect(big.pictureUrl).toBeUndefined();
  });

  it("drops thumbnails that are not Nexus images and leaves queued bars empty", () => {
    const view = ModSyncLobbyViewMapper.instance.build({
      serverMods: [mod("Q", 10, "https://example.com/x.jpg")],
      syncStates: [],
    });
    expect(view.rows[0]!.pictureUrl).toBeUndefined();
    expect(view.rows[0]!.barProgress).toBe(0);
    expect(view.totalPercentLabel).toBe("0%");
  });
});
