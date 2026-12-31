// Detects the DEV ?mock query for offline galaxy development.
import type { ConquestSessionPort } from "../../net/ConquestSessionPort.js";
import { MockConquestSession } from "./MockConquestSession.js";

/** True when Vite DEV and the URL includes ?mock. */
export function isDevMockQuery(): boolean {
  if (!import.meta.env.DEV) return false;
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).has("mock");
}

/** Creates a mock session when the dev mock flag is set (`?player=0..3` picks the seat, `?battle=1` or `failed` a battle, `?waiting=1` paused planning, `?ships=full` full fleets, `?order=1` a commander order after load, `?chat=1` another player's chat line after load, `?credits=1` a looping buy and turn-end income for the credits ledger, `?moves=1` a ship flying a lane every 16 s, `?comeback=ship|respawn` the viewer side gaining the comeback bonus after load, `?respawn=N` the viewer's last ship waiting N turns to respawn, on a loop (`&blocked=1` adds a turn with no free world), `?singleplayer=1` a singleplayer campaign with no turn timer, `?trends=long` 30 turns of graph data, `?movetest=1` enemy ships to move onto, with a Reset button). */
export async function createDevMockSessionIfRequested(): Promise<ConquestSessionPort | null> {
  if (!isDevMockQuery()) return null;
  const params = new URLSearchParams(window.location.search);
  const rawPlayer = params.get("player");
  const playerID = rawPlayer === "1" || rawPlayer === "2" || rawPlayer === "3" ? rawPlayer : "0";
  return MockConquestSession.create(playerID, {
    connHealth: params.get("connHealth") ?? undefined,
    cmdrHealth: params.get("cmdrHealth") ?? undefined,
    cmdrLost: params.get("cmdrLost") === "1",
    cmdrSuccession: params.get("cmdrSuccession") ?? undefined,
    battle: params.get("battle") === "1",
    battleFailed: params.get("battle") === "failed",
    cheats: params.get("cheats") === "1",
    victory: params.get("victory") ?? undefined,
    defeat: params.get("defeat") ?? undefined,
    election: params.get("election") ?? undefined,
    waiting: params.get("waiting") === "1",
    fullFleets: params.get("ships") === "full",
    orderDemo: params.get("order") === "1",
    inactionDemo: params.get("inaction") === "1",
    chatDemo: params.get("chat") === "1",
    creditsDemo: params.get("credits") === "1",
    moveDemo: params.get("moves") === "1",
    comebackDemo: params.get("comeback") ?? undefined,
    respawnDemo: Number(params.get("respawn")) || undefined,
    respawnBlocked: params.get("blocked") === "1",
    play: params.get("singleplayer") === "1" ? "singleplayer" : params.get("coop") === "1" ? "coop" : undefined,
    longTrends: params.get("trends") === "long",
    moveTest: params.get("movetest") === "1",
  });
}
