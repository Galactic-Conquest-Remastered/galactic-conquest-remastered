// Memoized galaxy overlay view model from the live session's view and recent events.
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useConquestSession } from "../../net/hooks/ConquestProvider.js";
import { ServerClock } from "../../net/ServerClock.js";
import { GalaxyAggregateMapper } from "./GalaxyAggregateMapper.js";
import type { GalaxyAggregateView } from "./types.js";

/** Maps the CampaignView into galaxy, shop, election, and campaign views (undefined before the first view). */
export function useGalaxyView(): GalaxyAggregateView | undefined {
  const session = useConquestSession();
  const subscribe = useCallback((listener: () => void) => session?.subscribe(listener) ?? (() => {}), [session]);
  const read = useCallback(() => session?.getSnapshot(), [session]);
  const snapshot = useSyncExternalStore(subscribe, read, read);
  const view = snapshot?.view;
  const events = snapshot?.events;
  return useMemo(() => {
    if (!view || !events) return undefined;
    return GalaxyAggregateMapper.instance.map({ view, events, nowMs: ServerClock.instance.nowMs() });
  }, [view, events]);
}
