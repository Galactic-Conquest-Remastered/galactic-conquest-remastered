// Scales a fixed 1920×1080 stage to fit the Tauri window.
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";

const STAGE_W = 1920;
const STAGE_H = 1080;

type StageViewportProps = {
  children: ReactNode;
  /** Full-window layer behind the stage, scaled to cover so a non-16:9 window shows no black bars. */
  backdrop?: ReactNode;
};

/**
 * Unscaled layer the size and place of the stage, for `<video>`: WebView2 draws a video under the stage's
 * `transform: scale()` into a too-small box for its first frames at display scales above 100%.
 */
const StageUnderlayContext = createContext<HTMLElement | null>(null);

/** The stage underlay element to portal a video into; null until the viewport has mounted. */
export function useStageUnderlay(): HTMLElement | null {
  return useContext(StageUnderlayContext);
}

// Fit scale (stage inside the window) and cover scale (backdrop filling it) for the current viewport.
function stageScales(): { fit: number; cover: number } {
  const sx = window.innerWidth / STAGE_W;
  const sy = window.innerHeight / STAGE_H;
  return { fit: Math.min(sx, sy), cover: Math.max(sx, sy) };
}

// Letterboxes and transform-scales child content to the viewport.
export function StageViewport({ children, backdrop }: StageViewportProps) {
  const [scales, setScales] = useState(stageScales);
  const [underlay, setUnderlay] = useState<HTMLDivElement | null>(null);

  useEffect(() => {
    const updateScales = () => setScales(stageScales());
    updateScales();
    window.addEventListener("resize", updateScales);
    return () => window.removeEventListener("resize", updateScales);
  }, []);

  return (
    <div className="stage-letterbox">
      {backdrop ? (
        <div className="stage-cover" style={{ transform: `scale(${scales.cover})` }}>
          {backdrop}
        </div>
      ) : null}
      <div
        ref={setUnderlay}
        className="stage-underlay"
        style={{ width: STAGE_W * scales.fit, height: STAGE_H * scales.fit }}
      />
      <div className="stage-scaler" style={{ transform: `scale(${scales.fit})` }}>
        <StageUnderlayContext.Provider value={underlay}>{children}</StageUnderlayContext.Provider>
      </div>
    </div>
  );
}
