// Whether the map can be seen: our window is not hidden or minimized and Battlefront is not the foreground window.
import { useSyncExternalStore } from "react";

/** Shell event: Battlefront gained (true) or lost (false) the foreground. */
const FRONT_EVENT = "battlefront-in-front";

/** One shared store over the page visibility and the shell's Battlefront-in-front signal. */
export class MapScreen {
  static readonly instance = new MapScreen();
  private gameInFront = false;
  private pageVisible = typeof document === "undefined" || document.visibilityState === "visible";
  private started = false;
  private readonly listeners = new Set<() => void>();

  private constructor() {}

  /** True while the player can see the map. Unlike window focus, another app in front does not count. */
  onScreen(): boolean {
    this.start();
    return this.pageVisible && !this.gameInFront;
  }

  /** Calls `listener` whenever `onScreen` may have changed; returns the unsubscribe. */
  subscribe(listener: () => void): () => void {
    this.start();
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // Listens to page visibility, then (in Tauri) reads and follows the Battlefront foreground state.
  private start(): void {
    if (this.started || typeof document === "undefined") return;
    this.started = true;
    document.addEventListener("visibilitychange", () => {
      this.pageVisible = document.visibilityState === "visible";
      this.notify();
    });
    void this.followGame();
  }

  // Subscribes to the shell event first so no flip is missed, then reads the current value.
  private async followGame(): Promise<void> {
    try {
      const [{ listen }, { invoke }] = await Promise.all([import("@tauri-apps/api/event"), import("@tauri-apps/api/core")]);
      await listen<boolean>(FRONT_EVENT, ({ payload }) => this.setGameInFront(payload));
      this.setGameInFront(await invoke<boolean>("battlefront_in_front"));
    } catch {
      /* not running in Tauri: the game is never in front */
    }
  }

  // Stores the Battlefront foreground state and notifies listeners when it changed.
  private setGameInFront(inFront: boolean): void {
    if (inFront === this.gameInFront) return;
    this.gameInFront = inFront;
    this.notify();
  }

  // Tells every subscriber to re-read.
  private notify(): void {
    for (const listener of this.listeners) listener();
  }
}

/** React view of `MapScreen.onScreen`. */
export function useMapOnScreen(): boolean {
  return useSyncExternalStore(subscribeMapScreen, () => MapScreen.instance.onScreen(), () => true);
}

/** Subscribes to map-screen changes; one stable function, so React never resubscribes on render. */
function subscribeMapScreen(listener: () => void): () => void {
  return MapScreen.instance.subscribe(listener);
}
