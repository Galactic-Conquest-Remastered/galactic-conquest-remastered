// Scales a fixed 1920×1080 stage to fit the Tauri window.
import { useEffect, useState, type ReactNode } from "react";

const STAGE_W = 1920;
const STAGE_H = 1080;

type StageViewportProps = {
  children: ReactNode;
  /** Full-window layer behind the stage, scaled to cover so a non-16:9 window shows no black bars. */
  backdrop?: ReactNode;
};

// Fit scale (stage inside the window) and cover scale (backdrop filling it) for the current viewport.
function stageScales(): { fit: number; cover: number } {
  const sx = window.innerWidth / STAGE_W;
  const sy = window.innerHeight / STAGE_H;
  return { fit: Math.min(sx, sy), cover: Math.max(sx, sy) };
}

// Letterboxes and transform-scales child content to the viewport.
export function StageViewport({ children, backdrop }: StageViewportProps) {
  const [scales, setScales] = useState(stageScales);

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
      <div className="stage-scaler" style={{ transform: `scale(${scales.fit})` }}>
        {children}
      </div>
    </div>
  );
}
