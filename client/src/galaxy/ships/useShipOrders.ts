// React hook returning the locally selected ship id.
import { useSyncExternalStore } from "react";
import type { GalaxyViewState, Side } from "../model/types.js";
import { shipOrderStore } from "./ShipOrderStore";

/** Returns the selected fleet id. */
export function useShipOrders(_state: GalaxyViewState | null, _side: Side | null) {
  const selectedFleetId = useSyncExternalStore(
    shipOrderStore.subscribe,
    shipOrderStore.getSnapshot,
  );
  return { selectedFleetId };
}
