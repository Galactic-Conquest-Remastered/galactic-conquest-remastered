// Reveals the main window (created hidden) once the first frame has painted, so users never see an unstyled launch.
import { applyWindowMode } from "../app/appWindowMode";

/** Applies the saved window mode, then shows the Tauri window after two animation frames; a no-op outside Tauri. */
export function showWindowAfterFirstPaint(): void {
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      void applyWindowMode()
        .then(() => import("@tauri-apps/api/window"))
        .then(({ getCurrentWindow }) => getCurrentWindow().show())
        .catch(() => undefined);
    }),
  );
}
