// Ephemeral move feedback above the galaxy canvas: holds for its TTL, then fades out before clearing.
import { useEffect, useRef, useState } from "react";

/** Fade-out length in ms; keep in step with `.gx-scene-toast` in GalaxyOverlayApp.css. */
const FADE_MS = 400;

type GalaxySceneToastProps = {
  message: string | null;
  onClear: () => void;
  ttlMs?: number;
};

/** Small non-modal toast for rejected or failed fleet moves. */
export function GalaxySceneToast({
  message,
  onClear,
  ttlMs = 2500,
}: GalaxySceneToastProps) {
  const [leaving, setLeaving] = useState(false);
  // Latest clear handler, so a parent re-render does not restart the timers.
  const clearRef = useRef(onClear);
  clearRef.current = onClear;

  useEffect(() => {
    if (!message) return;
    setLeaving(false);
    const fade = window.setTimeout(() => setLeaving(true), ttlMs);
    const clear = window.setTimeout(() => clearRef.current(), ttlMs + FADE_MS);
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(clear);
    };
  }, [message, ttlMs]);

  if (!message) return null;
  return (
    <div className={`gx-scene-toast${leaving ? " is-leaving" : ""}`} role="status">
      {message}
    </div>
  );
}
