// Reveals the main window (created hidden) once the first frame has painted, so users never see an unstyled launch.
import type { PhysicalSize } from "@tauri-apps/api/dpi";
import { applyWindowMode } from "../app/appWindowMode";

/** Root class that keeps the page invisible until the webview reports the window's real size. */
const SIZING_CLASS = "is-window-sizing";

/** Longest wait for the webview size to catch up after show; the page is revealed regardless. */
const SIZE_SETTLE_TIMEOUT_MS = 400;

/** Hides the page, then shows the Tauri window after two animation frames and reveals the page once sized. */
export function showWindowAfterFirstPaint(): void {
  document.documentElement.classList.add(SIZING_CLASS);
  requestAnimationFrame(() => requestAnimationFrame(() => void showWindowThenReveal()));
}

// Applies the saved mode, shows the window, waits for the viewport to match it, then reveals the page.
async function showWindowThenReveal(): Promise<void> {
  try {
    await applyWindowMode();
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const appWindow = getCurrentWindow();
    await appWindow.show();
    await viewportMatching(await appWindow.innerSize());
  } catch {
    /* not running in Tauri */
  }
  requestAnimationFrame(() =>
    requestAnimationFrame(() => document.documentElement.classList.remove(SIZING_CLASS)),
  );
}

// Resolves once the page viewport matches the window's client area, or after the settle timeout.
function viewportMatching(windowSize: PhysicalSize): Promise<void> {
  return new Promise((resolve) => {
    const finish = () => {
      window.removeEventListener("resize", check);
      clearTimeout(timer);
      resolve();
    };
    const check = () => {
      if (viewportMatches(windowSize)) finish();
    };
    const timer = setTimeout(finish, SIZE_SETTLE_TIMEOUT_MS);
    window.addEventListener("resize", check);
    check();
  });
}

// True when the page's CSS viewport, in physical pixels, is within rounding of the window's client area.
function viewportMatches(windowSize: PhysicalSize): boolean {
  const ratio = window.devicePixelRatio;
  const tolerance = Math.ceil(ratio) + 1;
  return (
    Math.abs(window.innerWidth * ratio - windowSize.width) <= tolerance &&
    Math.abs(window.innerHeight * ratio - windowSize.height) <= tolerance
  );
}
