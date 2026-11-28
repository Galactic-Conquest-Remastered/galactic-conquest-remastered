// React bindings for the shared mod services.
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { cosmeticCheck, type IsCosmeticMod } from "../catalog/catalogEntries.js";
import type { LibraryMod, ServerModEntry, SyncState } from "../types.js";
import { ModServices } from "../ModServices.js";

type Subscribable<T> = { get: () => T; subscribe: (listener: () => void) => () => void };

/** Reads one service store. */
export function useStoreValue<T>(store: Subscribable<T>): T {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}

/** Installed mods on disk, or null before the first list. */
export function useInstalledLibrary(): readonly LibraryMod[] | null {
  return useStoreValue(ModServices.instance.installed);
}

/** Cosmetic check for the installed library; collections drop these mods when applied. */
export function useIsCosmeticMod(): IsCosmeticMod {
  const installed = useInstalledLibrary();
  return useMemo(() => cosmeticCheck(installed), [installed]);
}

/** Live per-mod sync states from the coordinator. */
export function useSyncStates(): readonly SyncState[] {
  const { coordinator } = ModServices.instance;
  const subscribe = useCallback((listener: () => void) => coordinator.subscribe(listener), [coordinator]);
  return useSyncExternalStore(subscribe, () => coordinator.getStates());
}

/** Mod key of a server entry, matching the view mappers. */
export function entryKey(mod: ServerModEntry): string {
  return `${mod.name}\0${mod.version}`;
}
