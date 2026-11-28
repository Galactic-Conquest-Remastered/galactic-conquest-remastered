// Small popup saying in one sentence what an upgrade card does.
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "./UpgradeExplainer.css";

// One-sentence explainers keyed by upgrade card id.
const EXPLAINERS: Record<string, string> = {
  "gun-tier":
    "Raises your side's blaster tier. Each tier gives every trooper class a stronger weapon in the next battle.",
  "gun-attachments":
    "Unlocks weapon attachments for your troopers. Each tier opens more attachments on every blaster.",
  "star-level":
    "Sets the rarity of your star cards, from Common up to Epic. Higher rarity makes every equipped card stronger.",
};

const EXIT_MS = 180;

type UpgradeExplainerProps = {
  id: string;
  name: string;
  onClose: () => void;
};

// Fits the 1920×1080 stage for a body-level portal.
function useStageScale(): number {
  const [scale, setScale] = useState(1);
  useEffect(() => {
    const update = () => setScale(Math.min(window.innerWidth / 1920, window.innerHeight / 1080));
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  return scale;
}

// Centered BF II card over the dimmed shop; any click or key plays the exit, then closes.
export function UpgradeExplainer({ id, name, onClose }: UpgradeExplainerProps) {
  const scale = useStageScale();
  const [closing, setClosing] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  // Starts the exit animation once, then unmounts.
  const dismiss = useCallback(() => {
    if (timer.current !== undefined) return;
    setClosing(true);
    timer.current = window.setTimeout(onClose, EXIT_MS);
  }, [onClose]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      event.stopPropagation();
      event.preventDefault();
      dismiss();
    }
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
    };
  }, [dismiss]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  return createPortal(
    <div
      className={`gx-explain-dim gx-hit${closing ? " is-closing" : ""}`}
      role="dialog"
      aria-label={name}
      onClick={dismiss}
    >
      <div className="gx-explain" style={{ scale: String(scale) }}>
        <div className="gx-explain-aur">{name}</div>
        <h2>{name}</h2>
        <p>{EXPLAINERS[id] ?? ""}</p>
      </div>
    </div>,
    document.body,
  );
}
