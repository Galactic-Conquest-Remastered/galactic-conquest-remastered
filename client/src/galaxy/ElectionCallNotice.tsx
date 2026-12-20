// Floating left-edge notice when a teammate calls a manual commander election petition.
import { useEffect, useState } from "react";
import { playClickSound, playHoverSound } from "../ui/sounds";
import "./ElectionCallNotice.css";

type ElectionCallNoticeProps = {
  standing: number;
  needed: number;
  /** True when the viewer cannot stand (commander). */
  disabled?: boolean;
  onStand: () => void;
  onDismiss: () => void;
  /** Sliding out; set by `NoticeSlot`. */
  leaving?: boolean;
};

/** Slides in along the left edge when a manual commander election petition opens. */
export function ElectionCallNotice({
  standing,
  needed,
  disabled = false,
  onStand,
  onDismiss,
  leaving,
}: ElectionCallNoticeProps) {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const id = window.requestAnimationFrame(() => setShown(true));
    return () => window.cancelAnimationFrame(id);
  }, []);

  return (
    <aside
      className={`gx-ecn gx-hit${shown ? " is-in" : ""}${leaving ? " is-leaving" : ""}`}
      aria-label="Election petition"
    >
      <button
        type="button"
        className="gx-ecn-x"
        aria-label="Dismiss"
        onMouseEnter={playHoverSound}
        onClick={() => {
          playClickSound("soft");
          onDismiss();
        }}
      >
        ×
      </button>
      <div className="gx-ecn-kicker">
        <span className="gx-ecn-pip" aria-hidden="true" />
        Petition open
      </div>
      <div className="gx-ecn-title">Election call</div>
      <div className="gx-ecn-count">
        <b>{standing}</b>
        <span>/ {needed} stood</span>
      </div>
      <div
        className="gx-ecn-bar"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={needed}
        aria-valuenow={standing}
      >
        {Array.from({ length: needed }, (_, i) => (
          <span key={i} className={i < standing ? "is-on" : ""} />
        ))}
      </div>
      <button
        type="button"
        className="gx-ecn-btn"
        disabled={disabled}
        onMouseEnter={disabled ? undefined : playHoverSound}
        onClick={
          disabled
            ? undefined
            : () => {
                playClickSound("soft");
                onStand();
              }
        }
      >
        Stand
      </button>
    </aside>
  );
}
