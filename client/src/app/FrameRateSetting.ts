// Saved galaxy map frame rate limit, with the choices offered for the monitor's refresh rate.
import { useSyncExternalStore } from "react";
import { Maybe } from "true-myth";

/** `display` follows the monitor's refresh rate; a number caps the map at that many frames per second. */
export type FrameRateLimit = "display" | number;

/** Saved choice plus the refresh rate of the monitor the window is on. */
export type FrameRateState = { limit: FrameRateLimit; refreshHz: number };

export const DEFAULT_FRAME_RATE_LIMIT: FrameRateLimit = "display";

/** Common caps; only those under the monitor's refresh rate are offered. */
const STANDARD_CAPS = [30, 60, 75, 90, 120, 144, 165, 240] as const;
const STORAGE_KEY = "gc.frameRateLimit";
/** Assumed until the shell reports the real rate. */
const FALLBACK_REFRESH_HZ = 60;
const MOVE_SETTLE_MS = 400;

/** One store for the saved limit and the live refresh rate. */
export class FrameRateSetting {
  static readonly instance = new FrameRateSetting();
  private state: FrameRateState = { limit: readSavedLimit(), refreshHz: FALLBACK_REFRESH_HZ };
  private readonly listeners = new Set<() => void>();
  private started = false;
  private moveTimer = 0;

  private constructor() {}

  /** Current limit and refresh rate; a new object on every change. */
  snapshot = (): FrameRateState => {
    this.start();
    return this.state;
  };

  /** Calls `listener` on any change; returns the unsubscribe. */
  subscribe = (listener: () => void): (() => void) => {
    this.start();
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Saves a limit and notifies subscribers. */
  set(limit: FrameRateLimit): void {
    try {
      localStorage.setItem(STORAGE_KEY, String(limit));
    } catch {
      /* storage blocked: the choice lasts for this run only */
    }
    this.update({ ...this.state, limit });
  }

  /** Asks the shell for the refresh rate of the window's monitor again. */
  async refresh(): Promise<void> {
    try {
      const { invoke } = await import("@tauri-apps/api/core");
      const hz = await invoke<number | null>("display_refresh_rate");
      if (hz && hz !== this.state.refreshHz) this.update({ ...this.state, refreshHz: hz });
    } catch {
      /* plain browser dev: keep the fallback rate */
    }
  }

  // Reads the rate once and again whenever the window settles on a (possibly different) monitor.
  private start(): void {
    if (this.started || typeof window === "undefined") return;
    this.started = true;
    void this.refresh();
    void this.followWindowMoves();
  }

  // Re-reads the rate shortly after the window stops moving.
  private async followWindowMoves(): Promise<void> {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().onMoved(() => {
        window.clearTimeout(this.moveTimer);
        this.moveTimer = window.setTimeout(() => void this.refresh(), MOVE_SETTLE_MS);
      });
    } catch {
      /* not running in Tauri */
    }
  }

  // Swaps in the new state and notifies.
  private update(next: FrameRateState): void {
    this.state = next;
    this.listeners.forEach((listener) => listener());
  }
}

/** Pure rules for turning the saved limit into choices and a frame cap. */
export class FrameRateChoices {
  static readonly instance = new FrameRateChoices();

  private constructor() {}

  /** Choices from lowest to highest; the last one is the display's own rate. */
  options(refreshHz: number): FrameRateLimit[] {
    return [...STANDARD_CAPS.filter((cap) => cap < refreshHz), "display"];
  }

  /** The saved limit as one of today's choices: a cap at or above the display rate reads as the display rate. */
  effective(state: FrameRateState): FrameRateLimit {
    return state.limit !== "display" && state.limit < state.refreshHz ? state.limit : "display";
  }

  /** Frames per second to hold the map to, or nothing when it should draw at the display's rate. */
  cap(state: FrameRateState): Maybe<number> {
    const limit = this.effective(state);
    return limit === "display" ? Maybe.nothing() : Maybe.just(limit);
  }

  /** Readout for a choice, e.g. `60 FPS`; the display choice shows the display's rate. */
  label(limit: FrameRateLimit, refreshHz: number): string {
    return `${limit === "display" ? refreshHz : limit} FPS`;
  }
}

/** Live limit and refresh rate for React. */
export function useFrameRateSetting(): FrameRateState {
  const setting = FrameRateSetting.instance;
  return useSyncExternalStore(setting.subscribe, setting.snapshot);
}

// Reads the saved limit; anything missing or unknown is the display's rate.
function readSavedLimit(): FrameRateLimit {
  try {
    const saved = Number(localStorage.getItem(STORAGE_KEY));
    return STANDARD_CAPS.some((cap) => cap === saved) ? saved : DEFAULT_FRAME_RATE_LIMIT;
  } catch {
    return DEFAULT_FRAME_RATE_LIMIT;
  }
}
