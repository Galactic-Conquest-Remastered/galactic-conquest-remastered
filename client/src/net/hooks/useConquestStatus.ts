// Exposes connection status, the local seat (with host and commander flags), and local link health.
import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { ConquestConnectionStatus, ConquestSnapshot } from "../ConquestSessionStore.js";
import { useConquestSession } from "./ConquestProvider.js";

export type ConquestStatusView = {
  status: ConquestConnectionStatus;
  playerID: string;
  /** True when the server says this seat is the campaign host. */
  isHost: boolean;
  localPlayer: ConquestSnapshot["localPlayer"];
  localConnection: ConquestSnapshot["localConnection"];
  closedReason: string | null;
};

/** Returns connection status, local seat row, and live local RTT/health. */
export function useConquestStatus(): ConquestStatusView {
  const session = useConquestSession();
  const subscribe = useCallback((listener: () => void) => session?.subscribe(listener) ?? (() => {}), [session]);
  // Read the store's stable snapshot object; deriving a new object here would loop forever.
  const read = useCallback(() => session?.getSnapshot(), [session]);
  const snap = useSyncExternalStore(subscribe, read, read);
  return useMemo(
    () => ({
      status: snap?.status ?? "disconnected",
      playerID: snap?.playerID ?? "",
      isHost: snap?.localPlayer?.isHost ?? false,
      localPlayer: snap?.localPlayer,
      localConnection: snap?.localConnection,
      closedReason: snap?.closedReason ?? null,
    }),
    [snap],
  );
}
