// Sample roster rows for the DEV `?screen=roster&mock=1` preview, which has no campaign session.
import type { LobbyRosterRow } from "./LobbyViewMapper.js";

/** Rows on both sides: the host, the viewer, and players still syncing. */
export function devRosterFixture(): LobbyRosterRow[] {
  const row = (id: string, name: string, side: "a" | "b", pct: number, extra: Partial<LobbyRosterRow> = {}): LobbyRosterRow => ({
    id,
    name,
    side,
    role: "player",
    connected: true,
    you: false,
    host: false,
    sync: { synced: pct === 100, pct },
    ...extra,
  });
  return [
    row("0", "Dev_Rebel", "a", 100, { host: true, you: true }),
    row("1", "Wedge_A", "a", 42),
    row("2", "Porkins_R", "a", 100),
    row("3", "Dev_Empire", "b", 100),
    row("4", "Veers_M", "b", 7),
  ];
}
