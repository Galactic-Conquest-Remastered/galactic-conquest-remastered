// Scales a fixed 1920×1080 stage to fit the Tauri window.
import { useEffect, useState, type ReactNode } from "react";

const STAGE_W = 1920;
const STAGE_H = 1080;

type StageViewportProps = {
  children: ReactNode;
  /** Full-window layer behind the stage, scaled to cover so a non-16:9 window shows no black bars. */
  backdrop?: ReactNode;
};

// Letterboxes and transform-scales child content to the viewport.
export function StageViewport({ children, backdrop }: StageViewportProps) {
  const [scale, setScale] = useState(1);
  const [coverScale, setCoverScale] = useState(1);

  useEffect(() => {
    // Fits the 1920×1080 stage inside the window; the backdrop layer covers it instead.
    function updateScale() {
      const sx = window.innerWidth / STAGE_W;
      const sy = window.innerHeight / STAGE_H;
      setScale(Math.min(sx, sy));
      setCoverScale(Math.max(sx, sy));
    }
    updateScale();
    window.addEventListener("resize", updateScale);
    return () => window.removeEventListener("resize", updateScale);
  }, []);

  return (
    <div className="stage-letterbox">
      {backdrop ? (
        <div className="stage-cover" style={{ transform: `scale(${coverScale})` }}>
          {backdrop}
        </div>
      ) : null}
      <div className="stage-scaler" style={{ transform: `scale(${scale})` }}>
        {children}
      </div>
    </div>
  );
}
