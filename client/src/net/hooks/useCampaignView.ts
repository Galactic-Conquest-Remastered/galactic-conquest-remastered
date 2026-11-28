// Subscribes to the latest CampaignView via useSyncExternalStore.
import { useSyncExternalStore } from "react";
import type { CampaignView } from "../wire/view.js";
import { useConquestSession } from "./ConquestProvider.js";

export { useGalaxyView } from "../../galaxy/model/useGalaxyView.js";

/** Returns the viewer's latest view, or a selected part of it (undefined before the first snapshot). */
export function useCampaignView(): CampaignView | undefined;
export function useCampaignView<T>(selector: (view: CampaignView | undefined) => T): T;
export function useCampaignView<T>(selector?: (view: CampaignView | undefined) => T): T | CampaignView | undefined {
  const session = useConquestSession();
  const read = () => {
    const view = session?.getSnapshot().view;
    return selector ? selector(view) : view;
  };
  return useSyncExternalStore((listener) => session?.subscribe(listener) ?? (() => {}), read, read);
}
