// Checks that the launch reveal keeps the page hidden until the webview viewport matches the shown window.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauriWindow = vi.hoisted(() => ({
  show: vi.fn(async () => undefined),
  innerSize: vi.fn(async () => ({ width: 1600, height: 900 })),
  available: true,
}));

vi.mock("../app/appWindowMode", () => ({ applyWindowMode: vi.fn(async () => undefined) }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => {
    if (!tauriWindow.available) throw new Error("not in Tauri");
    return tauriWindow;
  },
}));

import { showWindowAfterFirstPaint } from "./showMainWindow";

const SIZING_CLASS = "is-window-sizing";

// Sets the page viewport the reveal compares against the window's client area.
function setViewport(width: number, height: number): void {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: height });
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
}

// True while the page is still held invisible.
function isSizing(): boolean {
  return document.documentElement.classList.contains(SIZING_CLASS);
}

describe("showWindowAfterFirstPaint", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame"] });
    tauriWindow.available = true;
    document.documentElement.classList.remove(SIZING_CLASS);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("hides the page before the first paint", () => {
    showWindowAfterFirstPaint();

    expect(isSizing()).toBe(true);
  });

  it("reveals the page once the viewport matches the window", async () => {
    setViewport(1600, 900);

    showWindowAfterFirstPaint();
    await vi.advanceTimersByTimeAsync(100);

    expect(tauriWindow.show).toHaveBeenCalled();
    expect(isSizing()).toBe(false);
  });

  it("stays hidden while the viewport is stale and reveals after the resize", async () => {
    setViewport(1067, 600);

    showWindowAfterFirstPaint();
    await vi.advanceTimersByTimeAsync(100);
    const hiddenWhileStale = isSizing();
    setViewport(1600, 900);
    window.dispatchEvent(new Event("resize"));
    await vi.advanceTimersByTimeAsync(100);

    expect(hiddenWhileStale).toBe(true);
    expect(isSizing()).toBe(false);
  });

  it("reveals the page after the settle timeout when the size never matches", async () => {
    setViewport(1067, 600);

    showWindowAfterFirstPaint();
    await vi.advanceTimersByTimeAsync(600);

    expect(isSizing()).toBe(false);
  });

  it("reveals the page outside Tauri", async () => {
    tauriWindow.available = false;

    showWindowAfterFirstPaint();
    await vi.advanceTimersByTimeAsync(100);

    expect(isSizing()).toBe(false);
  });
});
