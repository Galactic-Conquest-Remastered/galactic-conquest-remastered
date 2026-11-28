// Left-edge card for a blocked fleet move message.
import { useEffect, useState } from "react";
import "../ElectionCallNotice.css";
import "./ships.css";

type MessageProps = { message: string; onDismiss: () => void };

/** Slide-in card for a blocked fleet order, in the left-edge notice chrome. */
export function ShipOrderNoticeMessage({ message, onDismiss }: MessageProps) {
  const [shown, setShown] = useState(false);

  // Slide the card in after mount.
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(id);
  }, []);

  return (
    <aside className={`gx-ecn gx-son gx-hit gx-move-block${shown ? " is-in" : ""}`} aria-label="Fleet order" role="status">
      <button type="button" className="gx-ecn-x" aria-label="Dismiss" onClick={onDismiss}>
        ×
      </button>
      <div className="gx-ecn-kicker">
        <i aria-hidden="true" />
        Fleet
      </div>
      <div className="gx-ecn-title">{message}</div>
    </aside>
  );
}
