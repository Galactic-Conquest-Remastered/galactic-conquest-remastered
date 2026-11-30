// Lobby mods panel count: installed server mods out of the server list.
import { describe, expect, it } from "vitest";
import { ModSyncLobbyViewMapper } from "./ModSyncLobbyViewMapper.js";
import type { ServerModEntry, SyncState } from "../types.js";

const mod = (name: string): ServerModEntry => ({ name, version: "1.0", fileSize: 1024 });

describe("ModSyncLobbyViewMapper", () => {
  it("counts the server mods this PC has installed", () => {
    const syncStates: SyncState[] = [
      { name: "A", version: "1.0", status: "synced" },
      { name: "B", version: "1.0", status: "missing" },
      { name: "C", version: "2.0", status: "synced" },
    ];
    const view = ModSyncLobbyViewMapper.instance.build({ serverMods: [mod("A"), mod("B"), mod("C")], syncStates });
    expect(view).toEqual({ installed: 1, total: 3 });
  });
});
